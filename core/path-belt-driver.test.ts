// The path-belt kind through the registered 'belt' driver: the descriptor's own
// plane places the ribbon, its declared states are the rail Configure reads, and
// an unsolvable state fails closed (the belt hides) instead of drawing a wrong route.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { at, must } from './checked.js';
import { pathBeltPose, pathBeltTeeth, validatePathBeltDescriptor } from './belt-driver/path_belt_model.js';
import { SmartBeltSolver } from './belt-driver/path_solver.js';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const {setModel}=await import('./state-model.js');
const {smartObjectDriver}=await import('./smart-objects.js');
const { loadBeltDescriptorData, registerBeltModel }=await import('./belt-driver/index.js');   // importing the module registers the belt driver

const DESCRIPTOR_ID='test/path-belt-z';
const PLANE_Z=-265.25;
const WIDTH_MM=6;

function document(materialLengthMm: number, planeZ = PLANE_Z){
  return {
    format:'monolith-smart-objects-v1',
    descriptors:{
      [DESCRIPTOR_ID]:{
        kind:'belt', model:'path-belt', label:'Test path belt',
        topology:'closed',
        plane:{zMm:planeZ, widthMm:WIDTH_MM},
        materialLengthMm,
        nodes:[
          {id:'front_right', centreMm:[91,-91], radiusMm:6.05, wrap:'ccw'},
          {id:'rear', centreMm:[0,91], radiusMm:6.05, wrap:'ccw'},
          {id:'front_left', centreMm:[-91,-91], radiusMm:6.05, wrap:'ccw'},
          {id:'tensioner', centreMm:[0,-48], radiusMm:5.69, wrap:'cw'},
        ],
        commonRadius:{nodes:['front_right','rear','front_left']},
        states:{
          slack:{offsets:{tensioner:[0,-5]}, commonRadiusMm:'hold-length'},
          seated:{offsets:{tensioner:[0,0]}, commonRadiusMm:'hold-length'},
        },
        appearance:{body:'Rubber - Soft', teeth:'Belt Tooth Face'},
      },
    },
  };
}

function create(materialLengthMm: number, planeZ?: number){
  setModel('smartObjectDescriptors', document(materialLengthMm, planeZ));
  const driver=smartObjectDriver('belt');
  assert.ok(driver,'importing the belt driver registers it');
  const parent=new THREE.Group();
  const record={id:'z_belt_test',kind:'belt',descriptor:DESCRIPTOR_ID,initialState:'slack',stepStates:{}};
  const instance=driver.create({record,stageId:'stage',vi:0,parent});
  assert.ok(instance,'the path-belt kind creates an instance');
  return {instance,parent};
}

function zRange(mesh: import('three').Mesh){
  const position=mesh.geometry.getAttribute('position');
  const count=mesh.geometry.drawRange.count>0?Math.min(position.count,mesh.geometry.drawRange.count):position.count;
  let low=Infinity, high=-Infinity;
  for(let index=0;index<count;index+=1){
    const z=position.getZ(index);
    low=Math.min(low,z); high=Math.max(high,z);
  }
  return {low,high};
}

test('the declared states, in order, are the rail Configure reads', ()=>{
  const {instance}=create(658.009);
  assert.deepEqual(instance.stateOrder?.(),['slack','seated']);
});

test('the ribbon sits on the descriptor plane, not on a fixed assumption', ()=>{
  const {instance}=create(658.009,-265.25);
  instance.apply('slack','slack',1);
  const ribbon=instance.meshes[0]!;
  const {low,high}=zRange(ribbon);
  assert.ok(Math.abs((low+high)/2-(-265.25))<1e-6,'the belt is centred on the project plane');
  assert.ok(Math.abs((high-low)-WIDTH_MM)<1e-6,'and is the descriptor width across');
});

test('a moving tensioner is posed by the state offsets and the loop keeps its length', ()=>{
  const {instance}=create(658.009);
  instance.apply('seated','slack',1);
  instance.apply('seated','slack',0.5);
  const ribbon=instance.meshes[0]!;
  assert.equal(ribbon.visible,true,'the belt draws at a moving state (a held loop that fails would hide it)');
  assert.ok(ribbon.geometry.drawRange.count>0,'the belt has routed samples');
  assert.equal(instance.meshes.length,4,'the ribbon and its three camera-only end parts');
  assert.ok(instance.meshes.slice(1).every(mesh=>(mesh.material as import('three').Material).visible===false),'the end parts are camera-only: their material never draws');
});

test('an unsolvable state fails closed: the belt hides and nothing throws', ()=>{
  const {instance}=create(600);
  const warn=console.warn;
  let warned=0;
  console.warn=()=>{ warned+=1; };
  try{
    instance.apply('seated','slack',1);
  }finally{
    console.warn=warn;
  }
  assert.equal(warned,1,'the failure is reported once');
  assert.equal(instance.meshes[0]!.visible,false,'the belt is hidden rather than drawn wrong');
});

test('a descriptor the model refuses is refused at creation, so the sync names it', ()=>{
  setModel('smartObjectDescriptors', document(658.009));
  const driver=smartObjectDriver('belt');
  assert.ok(driver);
  const broken=document(658.009) as {descriptors:Record<string,Record<string,unknown>>};
  broken.descriptors[DESCRIPTOR_ID]!.topology='figure-eight';
  setModel('smartObjectDescriptors', broken);
  const record={id:'z_belt_broken',kind:'belt',descriptor:DESCRIPTOR_ID,initialState:'slack',stepStates:{}};
  assert.throws(()=>driver.create({record,stageId:'stage',vi:0,parent:new THREE.Group()}),/topology must be open or closed/);
});

test('custom belt models plug in via registerBeltModel and unknown models are refused', async ()=>{
  const driver=smartObjectDriver('belt');
  assert.ok(driver);
  const customDoc={
    format:'monolith-smart-objects-v1',
    descriptors:{
      'test/unknown':{kind:'belt',model:'unregistered-model'},
      'test/custom':{kind:'belt',model:'custom-test-model',paths:'custom.json'},
    },
  };
  setModel('smartObjectDescriptors', customDoc);
  assert.throws(
    ()=>driver.create({record:{id:'b1',kind:'belt',descriptor:'test/unknown',initialState:'s',stepStates:{}},stageId:'stage',vi:0,parent:new THREE.Group()}),
    /unsupported belt model unregistered-model/,
  );
  const loadedUrls: string[]=[];
  let created=0;
  registerBeltModel('custom-test-model', {
    create(_descriptor, _vi, _parent){
      created+=1;
      return {meshes:[], apply(){}};
    },
    async loadData(descriptors, root, readJson){
      for(const d of Object.values(descriptors)) if(d.model==='custom-test-model' && d.paths) {
        loadedUrls.push(root + d.paths);
        await readJson(root + d.paths);
      }
    },
  });
  await loadBeltDescriptorData(customDoc, 'fixture', async url => ({url}));
  assert.deepEqual(loadedUrls, ['fixture/custom.json']);
  const inst=driver.create({record:{id:'b2',kind:'belt',descriptor:'test/custom',initialState:'s',stepStates:{}},stageId:'stage',vi:0,parent:new THREE.Group()});
  assert.ok(inst);
  assert.equal(created, 1);
});

test('path ribbons wind outward for both tooth sides and mirror smooth idlers', () => {
  const close = (actual: number, expected: number, label: string, tolerance = 1e-5) =>
    assert.ok(Math.abs(actual - expected) < tolerance, `${label}: ${actual} != ${expected}`);
  const appearance = { body: 'Rubber - Soft', teeth: 'Belt Tooth Face' };
  const xyLower = {
    kind: 'belt', model: 'path-belt', label: 'test XY belt, lower plane', topology: 'open', plane: { zMm: -30, widthMm: 6 }, appearance, teethSide: 'right',
    nodes: [
      { id: 'anchor_left', centreMm: [-10, 0], radiusMm: 0 },
      { id: 'left_idler', centreMm: [-70, -6], radiusMm: 5.69, wrap: 'ccw' },
      { id: 'left_return', centreMm: [-70, -60], radiusMm: 5.69, wrap: 'ccw' },
      { id: 'left_motor', centreMm: [-72, -72], radiusMm: 6.05, wrap: 'cw' },
      { id: 'left_rear', centreMm: [-72, 72], radiusMm: 6.05, wrap: 'cw' },
      { id: 'right_rear', centreMm: [72, 72], radiusMm: 6.05, wrap: 'cw' },
      { id: 'right_joint', centreMm: [72, 6], radiusMm: 6.05, wrap: 'cw' },
      { id: 'anchor_right', centreMm: [4, 0], radiusMm: 0 },
    ],
    states: { start: { routeMm: 0 }, tensioned: {} },
  };
  type TestNode = { id: string; centreMm: number[]; radiusMm: number; wrap?: string };
  const xyUpper = {
    ...xyLower, label: 'test XY belt, upper plane', plane: { zMm: -10, widthMm: 6 }, teethSide: undefined,
    nodes: (xyLower.nodes as TestNode[]).map(node => ({
      ...node, id: 'upper_' + node.id, centreMm: [-(node.centreMm[0] ?? 0), node.centreMm[1] ?? 0],
      ...(node.wrap ? { wrap: node.wrap === 'cw' ? 'ccw' : 'cw' } : {}),
    })),
  };
  const zLoop = {
    kind: 'belt', model: 'path-belt', label: 'test closed Z belt', topology: 'closed', plane: { zMm: -260, widthMm: 6 }, appearance, materialLengthMm: 658.009,
    nodes: [
      { id: 'z_front_right', centreMm: [91, -91], radiusMm: 6.05, wrap: 'ccw' },
      { id: 'z_rear', centreMm: [0, 91], radiusMm: 6.05, wrap: 'ccw' },
      { id: 'z_front_left', centreMm: [-91, -91], radiusMm: 6.05, wrap: 'ccw' },
      { id: 'z_tensioner', centreMm: [0, -48], radiusMm: 5.69, wrap: 'cw' },
    ],
    states: { tensioned: {} },
  };
  const pathBelts: Record<string, unknown> = { 'test/xy-belt-upper-v1': xyUpper, 'test/xy-belt-lower-v1': xyLower, 'test/z-belt-v1': zLoop };
  setModel('smartObjectDescriptors', { format: 'monolith-smart-objects-v1', descriptors: pathBelts });
  const driver = must(smartObjectDriver('belt'), 'belt driver');
  for (const id of Object.keys(pathBelts)) {
    const instance = must(driver.create({ record: { id, kind: 'belt', descriptor: id, initialState: 'tensioned', stepStates: {} }, stageId: 'test', vi: 0, parent: new THREE.Group() }), 'path belt');
    instance.apply('tensioned', 'tensioned', 1);
    const ribbon = at(instance.meshes, 0);
    const geometry = ribbon.geometry;
    const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
    const indices = must(geometry.index, 'ribbon indices');
    let checked = 0;
    for (let i = 0; i < Math.min(indices.count, geometry.drawRange.count); i += 3) {
      const a = new THREE.Vector3().fromBufferAttribute(positions, indices.getX(i));
      const b = new THREE.Vector3().fromBufferAttribute(positions, indices.getX(i + 1));
      const c = new THREE.Vector3().fromBufferAttribute(positions, indices.getX(i + 2));
      const face = b.sub(a).cross(c.sub(a));
      if (face.lengthSq() < 1e-14) continue;
      for (let j = i; j < i + 3; j++) {
        const stored = new THREE.Vector3().fromBufferAttribute(normals, indices.getX(j));
        assert.ok(face.dot(stored) > 0, `${id} triangle ${i / 3} faces its stored normals`);
      }
      checked++;
    }
    assert.ok(checked > 100, `${id} checked the routed ribbon faces`);
    instance.dispose?.();
  }
  for (const id of ['test/xy-belt-upper-v1', 'test/xy-belt-lower-v1']) {
    const descriptor = validatePathBeltDescriptor(pathBelts[id]);
    const pose = pathBeltPose(descriptor, 'tensioned', 'tensioned', 1);
    for (const tooth of pathBeltTeeth(pose, descriptor)) {
      const sample = SmartBeltSolver.pointAtDistance(pose.geometry.path, tooth.materialDistance);
      const primitive = must(pose.geometry.path.primitives[sample.primitiveIndex], 'tooth primitive');
      if (primitive.type !== 'arc') continue;
      const radial: [number, number] = [tooth.point[0] - primitive.center[0], tooth.point[1] - primitive.center[1]];
      close(radial[0] * tooth.normal[1] - radial[1] * tooth.normal[0], 0, `${id} radial`, 1e-8);
      const dot = radial[0] * tooth.normal[0] + radial[1] * tooth.normal[1];
      assert.equal(dot > 0, primitive.radius < 6, `${id}: back contacts smooth idler, teeth contact toothed pulley`);
    }
  }
  const lower = validatePathBeltDescriptor(xyLower);
  assert.throws(() => validatePathBeltDescriptor({ ...lower, teethSide: 'up' }), /teethSide must be left or right/);
});
