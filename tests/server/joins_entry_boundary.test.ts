// Whether a directional part goes into a bore is read from the receiver's real shape, never from the box around it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import { box as solid, type Mesh, writeGlb } from './glb.support.ts';
import { box, design, modelOf, place, root, sampleOf } from './joins_boxes.support.ts';

/** A square tube, or the same with one side open. */
function receiver(open: boolean): Mesh {
  const outline = open ? [[-4, -4], [4, -4], [4, 4], [2, 4], [2, -2], [-2, -2], [-2, 4], [-4, 4]] : [[-4, -4], [4, -4], [4, 4], [-4, 4], [-2, -2], [2, -2], [2, 2], [-2, 2]], faces: number[][] = [];
  const quad = (a: number, b: number, c: number, d: number): void => { faces.push([a, b, c], [a, c, d]); };
  if (open) {
    for (let i = 0; i < 8; i++) { const j = (i + 1) % 8; quad(i, j, j + 8, i + 8); }
    for (const [a, b, c, d] of [[0, 1, 4, 5], [0, 5, 6, 7], [1, 2, 3, 4]] as [number, number, number, number][]) { quad(d, c, b, a); quad(a + 8, b + 8, c + 8, d + 8); }
  } else for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; quad(i, j, j + 8, i + 8); quad(i + 4, i + 12, j + 12, j + 4); quad(i, i + 4, j + 4, j); quad(i + 8, j + 8, j + 12, i + 12); }
  return { vertices: [-2, 2].flatMap(z => outline.map(([x = 0, y = 0]) => [x, y, z])), faces };
}
/** What is said about an insert that arrives with its wide end first, into a receiver of this shape. */
function said(name: string, mesh: Mesh | null, size = 8): string[] {
  const folder = path.join(root, name), project = design([box('receiver', 'receiver', 0, 0, [size, size, 4]), box('insert', 'insert', 0, 0, [3, 3, 2])]);
  must(project.occ.get('insert'), 'insert').directional = { axis: [0, 0, 1], trailing: [0, 0, 1], leadingRadius: 1 };
  fs.mkdirSync(path.join(folder, 'core'), { recursive: true });
  const write = (file: string, value: unknown): void => { fs.writeFileSync(path.join(folder, file), JSON.stringify(value)); };
  write('core/datasets.registry.json', { datasets: { boxes: { manifest: 'manifest.json', lib: 'library.glb' } } });
  write('face_groups.json', {});
  write('manifest.json', { 'model:1': { objects: Object.fromEntries([...project.occ.values()].map(({ geomId }) => [geomId, `components/${geomId}.obj`])), parts: [...project.occ.values()].map(({ occId, geomId }) => ({ occId, geomId, comp: geomId })) } });
  if (mesh) fs.writeFileSync(path.join(folder, 'library.glb'), writeGlb([['geo_receiver', mesh], ['geo_insert', solid([3, 3, 2])]]));
  Object.assign(project, { root: folder });
  return sampleOf(modelOf(project, [{ id: 'fit', base: { part: { occ: ['receiver'] } }, inputs: [{ part: { occ: ['insert'] }, how: place('-z', 20) }] }])).problems.map(p => p.code);
}

test('the wide end first is warned about in a closed bore, and through an open side only named', () => {
  assert.deepEqual([said('closed', receiver(false)), said('open', receiver(true))], [['ARRIVAL_FROM_LEADING_SIDE'], ['ENTRY_THROUGH_OPEN_GAP']]);
});

test('without a whole shape of the receiver, or with one smaller than the part, the warning is said to be unproven', () => {
  const torn = receiver(false), inner = receiver(false);
  torn.faces.splice(0, 2);
  for (const vertex of inner.vertices) { vertex[0] = (vertex[0] ?? 0) / 8; vertex[1] = (vertex[1] ?? 0) / 8; }
  assert.deepEqual([said('missing', null), said('torn', torn), said('inner', inner, 1)], Array(3).fill(['ENTRY_SIDE_UNPROVEN', 'ARRIVAL_FROM_LEADING_SIDE']));
});
