export interface ReaderConfiguration { code: string; options: Record<string, string>; released: boolean }
export interface ReaderBuild { code: string; steps: string[] }
export interface LandedCamera {
  eye: number[];
  target: number[];
  up: number[];
  projection: string;
  scale: number
}
export interface PlayedSample {
  poses: Record<string, number[][]>;
  shapes: Record<string, number[][]>;
  faded: Record<string, number>
}
export interface PlayedStep {
  id: string;
  title: string;
  shown: string;
  stage: string;
  moving: string[];
  durationMs: number;
  camera: LandedCamera;
  samples: PlayedSample[]
}

export async function readerConfigurations(base: string): Promise<ReaderConfiguration[]> {
  const lanes = await import(base + 'core/build-lanes.js') as typeof import('../../core/build-lanes.ts');
  const { MATRIX_STATE } = await import(base + 'core/state-matrix.js') as typeof import('../../core/state-matrix.ts');
  const matrix = MATRIX_STATE.MAT, configs = lanes.matrixBuildConfigs(matrix);
  if (!configs.length) return [{ code: lanes.configCode(matrix, {}), options: {}, released: lanes.hasGuide(matrix, {}) }];
  return configs.map(config => {
    const { inactiveAxes } = lanes.buildConfigState(matrix, config);
    const options: Record<string, string> = {};
    for (const [axis, value] of Object.entries(config)) if (!inactiveAxes.has(axis)) options[axis] = String(value);
    return { code: lanes.configCode(matrix, config), options, released: lanes.hasGuide(matrix, config) };
  });
}

export async function readerBuild(base: string): Promise<ReaderBuild> {
  const { readerSurfaces } = await import(base + 'builder/app.js') as typeof import('../../builder/app.ts');
  const { configCode } = await import(base + 'core/build-lanes.js') as typeof import('../../core/build-lanes.ts');
  const { MATRIX_STATE } = await import(base + 'core/state-matrix.js') as typeof import('../../core/state-matrix.ts');
  const { CONFIGURATION_STATE } = await import(base + 'core/state-configuration.js') as typeof import('../../core/state-configuration.ts');
  const { pages } = await import(base + 'core/state-guide.js') as typeof import('../../core/state-guide.ts');
  return { code: configCode(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg), steps: readerSurfaces.buildMembers().map(i => pages()[i]?.id ?? '') };
}

export async function playStage(base: string, hash: string, times: number[]): Promise<PlayedStep[] | null> {
  const { readerSurfaces } = await import(base + 'builder/app.js') as typeof import('../../builder/app.ts');
  const nav = await import(base + 'builder/app-stage-nav.js') as typeof import('../../builder/app-stage-nav.ts');
  const { ST } = await import(base + 'core/state.js') as typeof import('../../core/state.ts');
  const { MODEL_STATE } = await import(base + 'core/state-model.js') as typeof import('../../core/state-model.ts');
  const { pages } = await import(base + 'core/state-guide.js') as typeof import('../../core/state-guide.ts');
  const { CURSOR_STATE } = await import(base + 'core/state-cursor.js') as typeof import('../../core/state-cursor.ts');
  const { setPlayer } = await import(base + 'core/state-player.js') as typeof import('../../core/state-player.ts');
  const { spanOf } = await import(base + 'core/page-player.js') as typeof import('../../core/page-player.ts');
  const THREE = await import('three');
  history.replaceState(history.state, '', '#' + hash);
  setPlayer('animOn', false);
  if (!readerSurfaces.enterRoutePreview()) return null;
  const cell = MODEL_STATE.cells[0]?.group;
  if (!pages().length || !cell) throw new Error(`No configured scene at #${hash}`);
  const round = (v: number): number => {
    if (!Number.isFinite(v)) throw new Error(`A non-finite number at #${hash}`);
    return Math.round(v * 1e6) / 1e6 || 0;
  };
  const vector = (v: InstanceType<typeof THREE.Vector3>): number[] => v.toArray().map(round);
  const toModel = (): InstanceType<typeof THREE.Matrix4> => {
    ST.scene.updateMatrixWorld(true);
    return cell.matrixWorld.clone().invert();
  };
  const shown = (mesh: InstanceType<typeof THREE.Object3D>): boolean => {
    for (let node: InstanceType<typeof THREE.Object3D> | null = mesh; node; node = node.parent) {
      if (!node.visible) return false;
      if (node === ST.scene) return true;
    }
    return false;
  };
  const camera = (): LandedCamera => {
    const inverse = toModel();
    const turn = cell.getWorldQuaternion(new THREE.Quaternion()).invert();
    const view = ST.camera;
    const flat = view instanceof THREE.OrthographicCamera;
    return {
      eye: vector(view.getWorldPosition(new THREE.Vector3()).applyMatrix4(inverse)), target: vector(ST.controls.target.clone().applyMatrix4(inverse)),
      up: vector(view.up.clone().applyQuaternion(turn)), projection: flat ? 'orthographic' : 'perspective',
      scale: round(flat ? (view.top - view.bottom) / view.zoom : view.getEffectiveFOV()),
    };
  };
  const POINTS = 9;
  const evenly = (n: number, read: (at: number) => number[]): number[] => n > 0 ? Array.from({ length: POINTS }, (_, k) => read(Math.round(k * (n - 1) / (POINTS - 1)))).flat() : [];
  const drawn = (mesh: InstanceType<typeof THREE.Object3D>): number[][] => {
    const buffers: number[][] = [], matrix = new THREE.Matrix4();
    mesh.traverse(node => {
      if (!node.visible) return;
      if (node instanceof THREE.InstancedMesh) {
        if (node.instanceMatrix.usage !== THREE.DynamicDrawUsage) return;
        buffers.push([node.count, ...evenly(node.count, at => {
          node.getMatrixAt(at, matrix);
          const e = matrix.elements;
          return [e[12], e[13], e[14], e[0], e[1], e[2]];
        })].map(round));
      } else if (node instanceof THREE.Mesh) {
        const g = node.geometry as InstanceType<typeof THREE.BufferGeometry>;
        const p = g.getAttribute('position');
        const idx = g.index;
        if (!(p instanceof THREE.BufferAttribute) || p.usage !== THREE.DynamicDrawUsage) return;
        const total = idx ? idx.count : p.count;
        const start = Math.min(g.drawRange.start, total);
        const count = Math.min(g.drawRange.count, total - start);
        buffers.push([start, count, ...evenly(count, at => {
          const v = idx ? idx.getX(start + at) : start + at;
          return [p.getX(v), p.getY(v), p.getZ(v)];
        })].map(round));
      }
    });
    return buffers;
  };
  const opacity = (mesh: InstanceType<typeof THREE.Mesh>): number => Math.min(...(Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map(m => m.opacity));
  const sample = (): PlayedSample => {
    const inverse = toModel();
    const found: PlayedSample = { poses: {}, shapes: {}, faded: {} };
    for (const [part, entry] of MODEL_STATE.registry) {
      const meshes = entry.meshes.filter(shown);
      if (!meshes.length) continue;
      found.poses[part] = meshes.map(m => m.matrixWorld.clone().premultiply(inverse).toArray().map(round));
      const buffers = meshes.flatMap(drawn);
      const lowest = Math.min(...meshes.map(opacity));
      if (buffers.length) found.shapes[part] = buffers;
      if (lowest < 0.999) found.faded[part] = round(lowest);
    }
    return found;
  };
  const played: PlayedStep[] = [];
  // Check the transport against the stage list on this build, even without a baseline.
  // Previous lands at the end of the prior chain. Next lands at the next head.
  const heads = nav.previewStepIndexes()
  let previous: number | null = null
  for (const [index, head] of heads.entries()) {
    nav.go(head)
    do {
      const page = pages()[CURSOR_STATE.cur];
      if (!page) throw new Error(`Page ${CURSOR_STATE.cur} of #${hash} is not there`);
      if (nav.displayedStep(CURSOR_STATE.cur) !== head || nav.adjacentPreviewStep(-1) !== previous || nav.adjacentPreviewStep(1) !== (heads[index + 1] ?? null)) {
        throw new Error(`Wrong step navigation at ${page.id} of #${hash}`)
      }
      const landed = camera();
      const samples: PlayedSample[] = [];
      for (const time of times) {
        nav.setProgress(time, { render: false, highlight: false });
        samples.push(sample());
      }
      played.push({ id: page.id, title: page.title, shown: document.getElementById('pvTitle')?.textContent?.trim() ?? '', stage: page.stage.id, moving: [...new Set(page.moving)].sort(), durationMs: round(spanOf(page)), camera: landed, samples });
    } while (nav.continueChain(1))
    previous = CURSOR_STATE.cur
  }
  return played;
}
