import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  applySpaceMouseCameraMotion,
  decodeSpaceMouseReport,
  normalizeSpaceMouseAxis,
  SPACEMOUSE_HID_FILTERS,
  SPACEMOUSE_ROTATION_GAIN,
  SPACEMOUSE_SPEED_GAIN,
  initSpaceMouse,
  reconnectSpaceMouse,
  releaseSpaceMouse,
  restoreMouseOrbitUp,
  spaceMouseMotionActive,
  spaceMouseDeviceMatches
} from './spacemouse.js';
import { ST } from './state.js';
import { must } from './checked.js';

function report(...values: number[]){
  const buffer=new ArrayBuffer(values.length*2), view=new DataView(buffer);
  values.forEach((value,index)=>view.setInt16(index*2,value,true));
  return view;
}

test('HID reports decode, axes normalize and the device filters match', () => {
  assert.deepEqual(decodeSpaceMouseReport(1,report(10,-20,30)),{
    translation:{x:10,y:-20,z:30}
  });
  assert.deepEqual(decodeSpaceMouseReport(2,report(-40,50,-60)),{
    rotation:{pitch:-40,roll:50,yaw:-60}
  });
  assert.deepEqual(decodeSpaceMouseReport(1,report(1,2,3,4,5,6)),{
    translation:{x:1,y:2,z:3},rotation:{pitch:4,roll:5,yaw:6}
  });
  assert.equal(decodeSpaceMouseReport(3,report(1,2,3)),null);
  assert.equal(normalizeSpaceMouseAxis(0),0);
  assert.equal(normalizeSpaceMouseAxis(10),0);
  assert.equal(normalizeSpaceMouseAxis(350),1);
  assert.equal(normalizeSpaceMouseAxis(-350),-1);
  assert.equal(SPACEMOUSE_SPEED_GAIN,2);
  assert.equal(SPACEMOUSE_ROTATION_GAIN,5);
  assert.deepEqual(SPACEMOUSE_HID_FILTERS,[
    {vendorId:0x046d,usagePage:0x01,usage:0x08},
    {vendorId:0x256f,usagePage:0x01,usage:0x08}
  ]);
  assert.equal(spaceMouseDeviceMatches({vendorId:0x256f,collections:[{usagePage:0x01,usage:0x08}]}),true);
  assert.equal(spaceMouseDeviceMatches({vendorId:0x256f,collections:[{usagePage:0xff0a,usage:0x01}]}),false);
  assert.equal(spaceMouseDeviceMatches({vendorId:0x1234,collections:[{usagePage:0x01,usage:0x08}]}),false);
});

test('six-axis input drives the camera the way Fusion object mode does', () => {
  const camera=new THREE.PerspectiveCamera(35,1,0.1,8000);
  camera.position.set(0,0,100);
  camera.up.set(0,1,0);
  camera.lookAt(0,0,0);
  // An OrbitControls stand-in: the camera motion reads and updates only these.
  type OrbitControls=import('three/addons/controls/OrbitControls.js').OrbitControls;
  const controlsStandIn={
    target:new THREE.Vector3(), minDistance:8, maxDistance:6000,
    enableRotate:true,enablePan:true,enableZoom:true,update(){}
  };
  const controls=controlsStandIn as unknown as OrbitControls;
  const baseDistance=camera.position.distanceTo(controls.target);
  assert.equal(applySpaceMouseCameraMotion(camera,controls,{
    translation:{x:0,y:1,z:0},rotation:{pitch:0,roll:0,yaw:0}
  },1/30),true);
  assert.ok(camera.position.distanceTo(controls.target)<baseDistance,'pulling the puck closer dollies toward the model');

  const targetBefore=controls.target.clone();
  applySpaceMouseCameraMotion(camera,controls,{
    translation:{x:1,y:0,z:0},rotation:{pitch:0,roll:0,yaw:0}
  },1/30);
  assert.ok(controls.target.x<targetBefore.x,'moving the puck right moves the model right on screen');

  const positionBefore=camera.position.clone();
  applySpaceMouseCameraMotion(camera,controls,{
    translation:{x:0,y:0,z:0},rotation:{pitch:1,roll:0,yaw:0}
  },1/30);
  assert.notDeepEqual(camera.position.toArray(),positionBefore.toArray(),'tilting the puck orbits the camera');
  assert.ok(camera.position.y>positionBefore.y,'positive puck Rx applies Fusion object-mode pitch');
  assert.ok(Math.abs(camera.position.distanceTo(controls.target)-positionBefore.distanceTo(controls.target))<1e-7,'orbit keeps target distance');

  const verticalTarget=controls.target.clone();
  applySpaceMouseCameraMotion(camera,controls,{
    translation:{x:0,y:0,z:1},rotation:{pitch:0,roll:0,yaw:0}
  },1/30);
  assert.ok(controls.target.y>verticalTarget.y,'moving the puck down moves the model down on screen');

  const rollCamera=new THREE.PerspectiveCamera(35,1,0.1,8000);
  rollCamera.position.set(0,0,100); rollCamera.up.set(0,1,0); rollCamera.lookAt(0,0,0);
  const rollControls={...controlsStandIn,target:new THREE.Vector3()} as unknown as OrbitControls;
  const rollPosition=rollCamera.position.clone(), rollUp=rollCamera.up.clone();
  applySpaceMouseCameraMotion(rollCamera,rollControls,{
    translation:{x:0,y:0,z:0},rotation:{pitch:0,roll:1,yaw:0}
  },1/30);
  assert.ok(rollCamera.position.distanceTo(rollPosition)<1e-7,'rolling the puck rolls the view axis without orbiting');
  assert.notDeepEqual(rollCamera.up.toArray(),rollUp.toArray(),'rolling the puck changes camera roll');
  assert.ok(rollCamera.up.x>0,'positive puck Ry applies Fusion object-mode roll');
  const rolledPosition=rollCamera.position.clone();
  assert.equal(restoreMouseOrbitUp(rollCamera,rollControls),true,'mouse-orbit handoff restores world up');
  assert.ok(rollCamera.up.distanceTo(new THREE.Vector3(0,1,0))<1e-12,'mouse orbit resumes on the Builder vertical axis');
  assert.ok(rollCamera.position.distanceTo(rolledPosition)<1e-12,'handoff changes roll without moving the camera');
  assert.equal(restoreMouseOrbitUp(rollCamera,rollControls),false,'an already-upright camera does not update twice');

  const yawCamera=new THREE.PerspectiveCamera(35,1,0.1,8000);
  yawCamera.position.set(0,0,100); yawCamera.up.set(0,1,0); yawCamera.lookAt(0,0,0);
  const yawControls={...controlsStandIn,target:new THREE.Vector3()} as unknown as OrbitControls;
  const yawPosition=yawCamera.position.clone();
  applySpaceMouseCameraMotion(yawCamera,yawControls,{
    translation:{x:0,y:0,z:0},rotation:{pitch:0,roll:0,yaw:1}
  },1/30);
  assert.notDeepEqual(yawCamera.position.toArray(),yawPosition.toArray(),'twisting the puck orbits around screen up');
  assert.ok(yawCamera.position.x>yawPosition.x,'positive puck Rz applies Fusion object-mode yaw');
});

test('an authorized SpaceMouse reconnects, idles, hands off with visibility and reconnects explicitly', async () => {
  const navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  const windowDescriptor=Object.getOwnPropertyDescriptor(globalThis,'window');
  const documentDescriptor=Object.getOwnPropertyDescriptor(globalThis,'document');
  const customEventDescriptor=Object.getOwnPropertyDescriptor(globalThis,'CustomEvent');
  const hidListeners=new Map<string,unknown>();
  const windowListeners=new Map<string,unknown>(), documentListeners=new Map<string,()=>unknown>();
  let getDevicesCalls=0, requestDeviceCalls=0, openCalls=0, closeCalls=0;
  type ReportListener=(event: {reportId:number;data:DataView})=>void;
  let deviceReportListener: ReportListener | null=null, frameRequests=0;
  const authorizedDevice={
    vendorId:0x256f,productId:0xc62e,productName:'SpaceMouse Wireless',
    collections:[{usagePage:0x01,usage:0x08}],opened:false,
    async open(){ this.opened=true; openCalls++; },
    async close(){ this.opened=false; closeCalls++; },
    addEventListener(type: string,listener: ReportListener){ if(type==='inputreport') deviceReportListener=listener; },
    removeEventListener(type: string,listener: ReportListener){ if(type==='inputreport'&&deviceReportListener===listener) deviceReportListener=null; }
  };
  ST.hooks={requestFrame(){ frameRequests++; }};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{hid:{
    addEventListener(type: string,listener: unknown){ hidListeners.set(type,listener); },
    async getDevices(){ getDevicesCalls++; return [authorizedDevice]; },
    async requestDevice(){ requestDeviceCalls++; return [authorizedDevice]; }
  }}});
  Object.defineProperty(globalThis,'window',{configurable:true,value:{
    addEventListener(type: string,listener: unknown){ windowListeners.set(type,listener); },
    dispatchEvent(){}
  }});
  Object.defineProperty(globalThis,'document',{configurable:true,value:{
    visibilityState:'visible',documentElement:{dataset:{}},
    addEventListener(type: string,listener: ()=>unknown){ documentListeners.set(type,listener); }
  }});
  Object.defineProperty(globalThis,'CustomEvent',{configurable:true,value:class{
    type: string; detail: unknown;
    constructor(type: string,options?: {detail?: unknown}){ this.type=type; this.detail=options&&options.detail; }
  }});

  const firstConnection=await initSpaceMouse();
  assert.equal(firstConnection.connected,true,'boot reopens a previously authorized SpaceMouse');
  assert.equal(openCalls,1);
  assert.equal(requestDeviceCalls,0,'automatic reconnect never opens the permission picker');
  assert.equal(hidListeners.has('connect'),true);
  assert.equal(hidListeners.has('disconnect'),true);
  assert.equal(document.documentElement.dataset.spacemouseState,'connected');
  assert.equal(documentListeners.has('visibilitychange'),true);
  assert.equal(windowListeners.has('pagehide'),true);
  assert.equal(typeof deviceReportListener,'function');
  const idleFrameRequests=frameRequests;
  must<ReportListener>(deviceReportListener,'the input report listener')({reportId:1,data:report(0,0,0)});
  assert.equal(frameRequests,idleFrameRequests,'idle SpaceMouse reports do not wake the renderer');
  must<ReportListener>(deviceReportListener,'the input report listener')({reportId:1,data:report(180,0,0)});
  assert.equal(frameRequests,idleFrameRequests+1,'real SpaceMouse motion wakes the renderer immediately');
  assert.equal(spaceMouseMotionActive(),true,'recent non-zero SpaceMouse input keeps animation frames active');
  must<ReportListener>(deviceReportListener,'the input report listener')({reportId:1,data:report(0,0,0)});
  assert.equal(spaceMouseMotionActive(),false,'the scheduler returns to idle as soon as device motion stops');

  (document as {visibilityState:string}).visibilityState='hidden';
  await must(documentListeners.get('visibilitychange'),'the visibilitychange listener')();
  assert.equal(authorizedDevice.opened,false,'the hidden surface closes its device handle');
  assert.equal(closeCalls,1);
  assert.equal(document.documentElement.dataset.spacemouseState,'disconnected');

  (document as {visibilityState:string}).visibilityState='visible';
  await must(documentListeners.get('visibilitychange'),'the visibilitychange listener')();
  assert.equal(authorizedDevice.opened,true,'the visible surface reacquires the authorized device');
  assert.equal(openCalls,2);
  assert.equal(requestDeviceCalls,0,'tab handoff never opens the permission picker');

  await releaseSpaceMouse();
  const secondConnection=await reconnectSpaceMouse();
  assert.equal(secondConnection.connected,true,'an authorized device can also be reacquired explicitly');
  assert.equal(openCalls,3);
  assert.ok(getDevicesCalls>=2);
  await releaseSpaceMouse();

  if(navigatorDescriptor) Object.defineProperty(globalThis,'navigator',navigatorDescriptor);
  else Reflect.deleteProperty(globalThis,'navigator');
  if(windowDescriptor) Object.defineProperty(globalThis,'window',windowDescriptor);
  else Reflect.deleteProperty(globalThis,'window');
  if(documentDescriptor) Object.defineProperty(globalThis,'document',documentDescriptor);
  else Reflect.deleteProperty(globalThis,'document');
  if(customEventDescriptor) Object.defineProperty(globalThis,'CustomEvent',customEventDescriptor);
  else Reflect.deleteProperty(globalThis,'CustomEvent');
});
