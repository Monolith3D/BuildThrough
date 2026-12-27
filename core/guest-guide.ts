import { allPartners, currentBuild, leftOut, openProject, partnerOf, setPartners, type LoadedProject } from './build-projects.js';
import type { BuildSpec } from './build-resolve.js';
import { must } from './checked.js';
import { indexOccurrenceSlots } from './instance.js';
import { openGuideOfBuild } from './open-guide.js';
import { partsDrawnByGuide, syncSceneAssetSeats } from './scene-asset-runtime.js';
import { CURSOR_STATE, setCursor } from './state-cursor.js';
import { GUIDE_STATE, setGuide } from './state-guide.js';
import { setMatrix } from './state-matrix.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { setProject } from './state-project.js';

function open({ id, ds, registry, cell, manifest, materialBindings, smartObjects, partDetails, sizes, guide }: LoadedProject, beside: () => readonly LoadedProject[], build: BuildSpec | null): void {
  const group = must(cell, id);
  setProject('projKey', id);
  setProject('DS', ds);
  setModel('registry', registry);
  setModel('cells', [{ group, root: group }]);
  setModel('MANIFEST', manifest);
  setModel('MATERIAL_BINDINGS', materialBindings);
  setModel('smartObjectDescriptors', smartObjects);
  setModel('PART_DETAILS', partDetails);
  setModel('BUILD', build);
  setMatrix('SIZES', sizes);
  setGuide('GUIDE', guide);
  setPartners(beside());
  delete group.userData.project;
  indexOccurrenceSlots();
}

export function inGuideOf<T>(id: string, run: () => T): T | undefined {
  const guest = partnerOf(id), home = openProject(), others = allPartners(), { BUILD } = MODEL_STATE, { OPEN } = GUIDE_STATE, { cur, t } = CURSOR_STATE;
  if (!guest?.guide || !guest.cell || !home.cell || !BUILD) return undefined;
  const build = currentBuild(BUILD.config), own = must(build.projects.find(project => project.id === id), id), out = leftOut(build, own), root = home.cell;
  const stood = [home, ...others].flatMap(({ cell }) => cell ? [{ cell, parent: cell.parent, visible: cell.visible, position: cell.position.clone(), quaternion: cell.quaternion.clone(), scale: cell.scale.clone() }] : []);
  try {
    open(guest, () => [home, ...others.filter(other => other !== guest)].map(project => ({ ...project, drawnByGuide: partsDrawnByGuide(project) })), { ...BUILD, out });
    root.parent?.add(guest.cell);
    guest.cell.position.copy(root.position);
    guest.cell.quaternion.identity();
    guest.cell.scale.copy(root.scale);
    guest.cell.visible = true;
    syncSceneAssetSeats(own.config);
    openGuideOfBuild();
    return run();
  } finally {
    open(home, () => others, BUILD);
    setGuide('OPEN', OPEN);
    setGuide('guideRev', GUIDE_STATE.guideRev + 1);
    setCursor('cur', cur);
    setCursor('t', t);
    for (const { cell, parent, visible, position, quaternion, scale } of stood) {
      parent?.add(cell);
      cell.visible = visible;
      cell.position.copy(position);
      cell.quaternion.copy(quaternion);
      cell.scale.copy(scale);
    }
  }
}
