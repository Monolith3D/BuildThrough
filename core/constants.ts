import * as THREE from 'three';
import { builderPage } from './data-transport.js';
export { DS_LABELS, PROJECTS, emptyDataset } from './projects.js';
export { PROG_KEY } from './progress-constants.js';

export const BUILDER_DEPLOY = builderPage();

export { SCREW_MM, SCREW_TURNS, SCREW_MIN_PHASE } from './motion-progress.js';

export const ISO=new THREE.Vector3(-0.5, Math.SQRT1_2, 0.5);

export const FIT_M=1.18;
export const STATIC_FACE_FIT_M=1.9;

export const HOME_FIT_COVER=0.87;
export const PROJECT_TILE_COVER=0.87;
export const PROJECT_CARD_W=1200, PROJECT_CARD_H=900;

export const CONFIGURE_FRAMES_THE_TURN=true;

export const FLIPY=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0), Math.PI);

export const PACKAGE_SHEET_NAME='Build_sheet.html';

export const PACKAGE_BOM_FOLDER='BOM';
export const PACKAGE_BOM_NAME='BOM.csv';

export const LSLOOK='monolith_studio_look_v2';
export const LSLOOK_GLOBAL='monolith_studio_global_look_v1';
export const LSLOOK_LOCK='monolith_studio_look_locked_v1';
