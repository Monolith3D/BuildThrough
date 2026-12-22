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

export async function readerConfigurations(base: string, project: string): Promise<ReaderConfiguration[]> {
  const lanes = await import(base + 'core/build-lanes.js') as typeof import('../../core/build-lanes.ts');
  const { MATRIX_STATE } = await import(base + 'core/state-matrix.js') as typeof import('../../core/state-matrix.ts');
  const { isPhaseSurfaceWithheldForBuild } = await import(base + 'core/phase-surfaces.js') as typeof import('../../core/phase-surfaces.ts');
  const matrix = MATRIX_STATE.MAT, configs = lanes.matrixBuildConfigs(matrix);
  if (!configs.length) return [{ code: lanes.configCode(matrix, {}), options: {}, released: !isPhaseSurfaceWithheldForBuild('builder.stage-preview', project, {}) }];
  return configs.map(config => {
    const { inactiveAxes } = lanes.buildConfigState(matrix, config);
    const options: Record<string, string> = {};
    for (const [axis, value] of Object.entries(config)) if (!inactiveAxes.has(axis)) options[axis] = String(value);
    return { code: lanes.configCode(matrix, config), options, released: !isPhaseSurfaceWithheldForBuild('builder.stage-preview', project, config) };
  });
}

export async function readerBuild(base: string): Promise<ReaderBuild> {
  const { readerSurfaces } = await import(base + 'builder/app.js') as typeof import('../../builder/app.ts');
  const { configCode } = await import(base + 'core/build-lanes.js') as typeof import('../../core/build-lanes.ts');
  const { MATRIX_STATE } = await import(base + 'core/state-matrix.js') as typeof import('../../core/state-matrix.ts');
  const { CONFIGURATION_STATE } = await import(base + 'core/state-configuration.js') as typeof import('../../core/state-configuration.ts');
  const { SEQUENCE_STATE } = await import(base + 'core/state-sequence.js') as typeof import('../../core/state-sequence.ts');
  const { currentStageReleaseView } = await import(base + 'core/stage-release.js') as typeof import('../../core/stage-release.ts');
  const steps = SEQUENCE_STATE.SEQ?.steps ?? [], { hidden } = currentStageReleaseView();
  return { code: configCode(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg), steps: readerSurfaces.buildMembers().filter(i => !hidden.has(String(steps[i]?.stageId || ''))).map(i => String(steps[i]?.key ?? '')) };
}

export async function playStage(base: string, hash: string, times: number[]): Promise<PlayedStep[] | null> {
  const { readerSurfaces } = await import(base + 'builder/app.js') as typeof import('../../builder/app.ts');
  const nav = await import(base + 'builder/app-stage-nav.js') as typeof import('../../builder/app-stage-nav.ts');
  const { ST } = await import(base + 'core/state.js') as typeof import('../../core/state.ts');
  const { MODEL_STATE } = await import(base + 'core/state-model.js') as typeof import('../../core/state-model.ts');
  const { SEQUENCE_STATE } = await import(base + 'core/state-sequence.js') as typeof import('../../core/state-sequence.ts');
  const { CURSOR_STATE } = await import(base + 'core/state-cursor.js') as typeof import('../../core/state-cursor.ts');
  const { setPlayer } = await import(base + 'core/state-player.js') as typeof import('../../core/state-player.ts');
  const { consumerStepTiming } = await import(base + 'core/consumer-player.js') as typeof import('../../core/consumer-player.ts');
  const { stepMotionInvolved } = await import(base + 'core/sequence.js') as typeof import('../../core/sequence.ts');
  const THREE = await import('three');
  history.replaceState(history.state, '', '#' + hash);
  setPlayer('animOn', false);
  if (!readerSurfaces.enterRoutePreview()) return null;
  const sequence = SEQUENCE_STATE.SEQ;
  const vi = CURSOR_STATE.previewVariant;
  const cell = MODEL_STATE.cells[vi ?? -1]?.group;
  if (!sequence || vi == null || !cell) throw new Error(`No configured scene at #${hash}`);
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
    if (mesh.userData['cellVi'] != null && mesh.userData['cellVi'] !== vi) return false;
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
  for (const head of nav.previewStepIndexes()) {
    nav.go(head);
    do {
      const index = CURSOR_STATE.cur, step = sequence.steps[index];
      if (!step?.key) throw new Error(`Step ${index} of #${hash} has no id`);
      const landed = camera();
      const moving = new Set(stepMotionInvolved(step, vi));
      const samples: PlayedSample[] = [];
      for (const time of times) {
        nav.setProgress(time, { render: false, highlight: false });
        samples.push(sample());
      }
      played.push({ id: String(step.key), title: String(step.title ?? ''), shown: document.getElementById('pvTitle')?.textContent?.trim() ?? '', stage: String(step.stageId ?? ''), moving: [...moving].sort(), durationMs: round(consumerStepTiming(index).span), camera: landed, samples });
    } while (nav.continueChain(1));
  }
  return played;
}
