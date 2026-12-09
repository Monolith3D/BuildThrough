import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ST } from './state.js';
import { setPanels } from './state-panels.js';
import { setSelection } from './state-selection.js';
import { setPlayer } from './state-player.js';
import { setCursor } from './state-cursor.js';
import { setConfiguration } from './state-configuration.js';
import { setSurfaces } from './state-surfaces.js';
import { setSequence } from './state-sequence.js';
import { setModel } from './state-model.js';
import { LIGHT0, applyEnvironmentTint, loadBuilderEnvironment } from './appearance.js';
import { BUILDER_LOOK_PROFILE } from './environment.js';
import { restoreMouseOrbitUp } from './spacemouse.js';

export function builderPixelRatio():number{
  const dpr=(typeof devicePixelRatio==='number'&&devicePixelRatio>0)?devicePixelRatio:1;
  return Math.min(dpr,1.5);
}

export function initScene(canvas:HTMLCanvasElement){
  ST.canvas = canvas;
  ST.renderer=new THREE.WebGLRenderer({canvas: ST.canvas, antialias:true, alpha:true, logarithmicDepthBuffer:true});
  ST.renderer.setPixelRatio(builderPixelRatio());
  ST.renderer.toneMapping=THREE.AgXToneMapping;
  ST.renderer.toneMappingExposure=1.0;
  ST.scene=new THREE.Scene();
  ST.camera=new THREE.PerspectiveCamera(35, 1, 0.1, 8000);
  ST.camera.up.set(0,1,0);
  ST.cameraP = ST.camera; ST.cameraO = new THREE.OrthographicCamera(-1,1,1,-1,0.1,8000); ST.cameraO.up.set(0,1,0);
  ST.controls=new OrbitControls(ST.camera, ST.canvas);
  ST.controls.enableDamping=true; ST.controls.dampingFactor=0.08; ST.controls.rotateSpeed=0.9;
  ST.controls.minDistance=8; ST.controls.maxDistance=6000;
  ST.controls.mouseButtons={ LEFT:null, MIDDLE:THREE.MOUSE.PAN, RIGHT:THREE.MOUSE.ROTATE };
  ST.controls.zoomToCursor=true;
  ST.canvas.addEventListener('pointerdown',(event:PointerEvent)=>{ if(event.button===2) restoreMouseOrbitUp(ST.camera,ST.controls); },{capture:true});
  ST.pmrem=new THREE.PMREMGenerator(ST.renderer);
  ST.L=Object.assign({}, LIGHT0);
  applyEnvironmentTint(true);
  void loadBuilderEnvironment();
  ST.envIntensity=BUILDER_LOOK_PROFILE.environment;
  ST.envSign = ST.envSign || -1;
  ST._envQ = ST._envQ || new THREE.Quaternion();
  ST.renderer.shadowMap.enabled=false;
  ST.keyLight=new THREE.DirectionalLight(0xffffff, 0.85);
  ST.keyLight.castShadow=false; ST.keyLight.shadow.mapSize.set(1024,1024); ST.keyLight.shadow.bias=-0.0006;
  ST.scene.add(ST.keyLight); ST.scene.add(ST.keyLight.target);
  ST.fillLight=new THREE.DirectionalLight(0xffffff, 0.3); ST.scene.add(ST.fillLight); ST.scene.add(ST.fillLight.target);
  ST.rimLight=new THREE.DirectionalLight(0xffffff, 0.4); ST.scene.add(ST.rimLight); ST.scene.add(ST.rimLight.target);
  ST.bounceLight=new THREE.DirectionalLight(0xffffff, 0); ST.scene.add(ST.bounceLight); ST.scene.add(ST.bounceLight.target);
  ST.groundMat = null; ST.lightCenter = new THREE.Vector3(); ST.lightRadius = 600;
  ST.pivot=new THREE.Group(); ST.pivot.rotation.x=-Math.PI/2;
  ST.scene.add(ST.pivot);
  setModel('registry', new Map());
  setModel('variants', []);
  setSelection('SEL', new Set()); setSelection('lastClick', null); setSelection('visOrder', []);
  setSequence('SEQ', null); setCursor('cur', 0); setCursor('t', 0); setPlayer('playing', false); setPlayer('playDir', 1); setPlayer('playStart', 0); setPlayer('playSpan', 1);
  setPlayer('replayPhase', 0); setPlayer('replayHome', 1);
  setPlayer('playAll', false); setPlayer('repeatAll', false); setPlayer('animOn', true); setPlayer('descOn', true);
  setCursor('previewVariant', null);
  setSurfaces('builderOn', false); setSurfaces('builderPreview', false); setPlayer('builderPlayEnd', null); setPlayer('builderPlayGroup', null); setPlayer('builderPlayStart', null);
  setSurfaces('configOn', false); setConfiguration('configured', false);
  setCursor('activeStage', 'start');
  ST.spreadRoot=new THREE.Group(); ST.pivot.add(ST.spreadRoot);
  setModel('cells', []); setPanels('spread', 120); setModel('nVar', 0); setPanels('spreadByDs', {}); setPanels('spreadSaved', false);
  ST._m4 = ST._m4 || new THREE.Matrix4();
  ST.hooks = ST.hooks || {};
}
