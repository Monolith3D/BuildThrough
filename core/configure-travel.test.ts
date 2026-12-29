import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { World } from './build-scene.support.ts';
import type { Sizer } from './sizing.js';
import { slidingBelt } from './configure-travel.support.ts';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '', hostname: 'localhost' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;
const THREE = await import('three');
const { configure, openBuild, partOf, tree } = await import('./build-scene.support.ts');
const { currentBuild } = await import('./build-projects.js');
const { must } = await import('./checked.js');
const { configureMotions, motionFor } = await import('./configure-travel.js');
const { atSize } = await import('./sizing.js');
const { travelBelt } = await import('./belt-driver/travel.js');
const { createInstalledBelt } = await import('./belt-driver/index.js');
const { buildPath } = await import('./belt-driver/path_solver.js');

const sizer: Sizer = {
  file: 'table.json', onPages: true, problems: () => [],
  at: (_doc, { project }, interactive) => ({
    key: interactive ? 'travel' : 'still', boxOf: (_part, box) => box,
    draw: () => ({
      write: () => '', undo: () => {},
      ...(interactive && { travel: {
        x: [-30, 45], y: [-25, 16], carriage: 'block', beam: [partOf(project, 'beam')],
      } }),
    }),
  }),
};

const world: World = {
  sides: {
    table: {
      matrix: tree({ type: ['R'] }, ['block', 'beam', 'rail']), sizes: { sizer, doc: {} },
      boxes: { block: [[10, 0, 0], [20, 10, 10]], beam: [[-60, -10, 0], [60, 0, 10]], rail: [[-70, -50, 0], [-60, 50, 10]] },
    },
    head: { matrix: tree({ kind: ['A'] }, ['tool']), boxes: { tool: [[0, 0, 10], [10, 10, 20]] } },
    bracket: { matrix: tree({ kind: ['B'] }, ['foot']), boxes: { foot: [[0, 0, -5], [10, 10, 0]] } },
  },
  pairs: [
    { projects: ['table', 'head'], rows: [], align: [{ project: 'head', datum: { occurrences: ['absent', 'block'], min: [0, 0, 0], max: [10, 10, 10] } }] },
    { projects: ['table', 'bracket'], rows: [], align: [{ project: 'bracket', datum: { occurrences: ['rail'], min: [0, 0, 0], max: [10, 100, 10] } }] },
  ],
};

test('a resolved seat carries only its own project, whichever guide is open, including a mesh without a guide', () => {
  for (const guide of ['table', 'head']) {
    const at = openBuild(guide, guide === 'head' ? world : { ...world, sides: { ...world.sides, head: { ...must(world.sides.head, 'head'), guide: null } } });
    configure();
    const [motion] = configureMotions(currentBuild());
    assert.ok(motion);
    const block = partOf(at('table'), 'block'), beam = partOf(at('table'), 'beam'), rail = partOf(at('table'), 'rail');
    const head = must(at('head').cell, 'head'), mount = head.position.clone();
    const bracket = must(at('bracket').cell, 'bracket'), fixed = bracket.position.clone();
    assert.deepEqual(new Set(motion.handles), new Set([block, partOf(at('head'), 'tool')]));
    for (const [x, y] of [[-30, -25], [45, -25], [45, 16], [-30, 16], [0, 0]] as const) {
      assert.equal(motion.move(x * 10, y * 10), true);
      assert.deepEqual(block.position.toArray(), [15 + x, 5 + y, 5]);
      assert.deepEqual(beam.position.toArray(), [0, -5 + y, 5]);
      assert.deepEqual(rail.position.toArray(), [-65, 0, 5]);
      assert.deepEqual(head.position.clone().sub(mount).toArray(), [x, y, 0]);
      assert.deepEqual(bracket.position, fixed);
      assert.equal(motion.move(x, y), false);
    }
    assert.equal(motion.move(NaN, 1), false);
    assert.deepEqual(block.userData.seat?.toArray(), [15, 5, 5]);
    assert.equal(atSize(currentBuild(), at('table'), 'pages')?.key, 'still');
    configure(false);
    assert.equal(configureMotions(currentBuild()).length, 0);
  }
});

test('a rotated mount uses the carriage basis and leaves hidden alternatives at home', () => {
  const at = openBuild('table', world);
  configure();
  const build = currentBuild(), table = at('table'), cell = must(table.cell, 'cell'), head = must(at('head').cell, 'head');
  const block = partOf(table, 'block'), beam = partOf(table, 'beam'), start = head.position.clone();
  const { ribbon: mesh, teeth, geometry } = createInstalledBelt({ stationCount: 400, toothCount: 100, toothDepth: 0.75, toothWidth: 9, withUv: true });
  const belt = { ...slidingBelt(40), mesh, teeth, widthMm: 9, contacts: new Map<string, string>() };
  const travel = { x: [-30, 45], y: [-25, 16], carriage: 'block', beam: [beam], belts: [belt] } as const;
  const bind = () => motionFor(build, table, travel);
  cell.rotation.z = Math.PI / 2;
  beam.visible = false;
  const rest = beam.position.clone(), motion = must(bind(), 'motion');
  motion.move(6, 8);
  assert.ok(head.position.clone().sub(start).distanceTo(new THREE.Vector3(-8, 6, 0)) < 1e-8);
  assert.deepEqual(beam.position, rest);
  assert.ok(Math.abs(geometry.getAttribute('position').getX(0) - 11) < 1e-4);
  motion.move(0, 0);
  mesh.visible = false;
  head.visible = false;
  const bare = must(bind(), 'bare');
  assert.deepEqual(bare.handles, [block]);
  bare.move(12, -9);
  assert.deepEqual(head.position, start);
  assert.ok(Math.abs(geometry.getAttribute('position').getX(0) - 5) < 1e-4);
  bare.move(0, 0);
  block.visible = false;
  assert.equal(bind(), null);
  block.visible = true;
  cell.visible = false;
  assert.equal(bind(), null);
  configure(false);
});

test('travel is off by default on a deployed site', () => {
  const at = openBuild('table', world);
  globalThis.location.hostname = 'example.com';
  try {
    assert.equal(atSize(currentBuild(), at('table'), 'configure')?.key, 'still');
  } finally { globalThis.location.hostname = 'localhost'; }
});

test('both belt planes retain their clamps, tooth pitch, pulley phase and hardware through repeated motion', () => {
  const { route, axes } = slidingBelt(40);
  const path = buildPath(route.nodes, route.topology);
  for (const flip of [1, -1]) {
    const { ribbon: mesh, geometry, teeth } = createInstalledBelt({ stationCount: 400, toothCount: 100, toothDepth: 0.75, toothWidth: 9, withUv: true });
    if (flip < 0) mesh.rotation.y = Math.PI;
    const pulley = new THREE.Mesh(), screw = new THREE.Mesh(), hidden = new THREE.Mesh();
    hidden.visible = false;
    pulley.position.x = flip * 40;
    screw.position.set(pulley.position.x, 3, 0);
    const write = travelBelt({ mesh, teeth, widthMm: 9, route, axes, contacts: new Map([['right', 'hub']]) },
      new Map([['hub', { meshes: [pulley], turnsWith: ['screw', 'absent'] }], ['screw', { meshes: [screw, hidden] }]]));
    const buffer = geometry.getAttribute('position'), matrices = teeth.instanceMatrix;
    write(0, 0);
    const firstY = buffer.getY(0), lastY = buffer.getY(geometry.drawRange.count / 24 * 8);
    for (const [x, y] of [[0, 0], [23, -11], [-28, 17], [10, 5], [0, 0]] as const) {
      pulley.position.y = y;
      write(x, y);
      assert.equal(geometry.getAttribute('position'), buffer);
      assert.equal(teeth.instanceMatrix, matrices);
      assert.equal(teeth.count, Math.round(path.totalLength / 2));
      const last = geometry.drawRange.count / 24 * 8;
      assert.ok(Math.abs(buffer.getX(0) - (5 + flip * x)) < 1e-4);
      assert.ok(Math.abs(buffer.getX(last) - (-5 + flip * x)) < 1e-4);
      assert.ok(Math.abs(buffer.getY(0) - firstY - y) < 1e-4);
      assert.ok(Math.abs(buffer.getY(last) - lastY - y) < 1e-4);
      assert.deepEqual(hidden.position.toArray(), [0, 0, 0]);
      const tooth = new THREE.Matrix4();
      teeth.getMatrixAt(0, tooth);
      assert.ok(Math.abs(new THREE.Vector3().setFromMatrixPosition(tooth).x - (6 + flip * x)) < 1e-4);
      const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -x * Math.PI / 20);
      assert.ok(pulley.quaternion.angleTo(rotation) < 1e-6);
      assert.ok(screw.position.distanceTo(new THREE.Vector3(0, 3, 0).applyQuaternion(rotation).add(pulley.position)) < 1e-6);
    }
  }
});
