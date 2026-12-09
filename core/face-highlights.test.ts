import { test } from 'node:test';
import assert from 'node:assert/strict';

const THREE=await import('three');
const {setSurfaces}=await import('./state-surfaces.js');
const {setModel}=await import('./state-model.js');
const {
  clearFaceHighlights,
  faceHighlightTargetKeys,
  normalizeFaceHighlight,
  resolveFaceGroup,
  syncFaceHighlights,
  THROUGH_RENDER_ORDER
}=await import('./face-highlights.js');
const {must}=await import('./checked.js');

const eq=(actual: unknown, expected: unknown, msg: string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

const geometry=new THREE.BufferGeometry();
geometry.setAttribute('position',new THREE.Float32BufferAttribute([
  0,0,0, 1,0,0, 1,1,0,
  0,0,0, 1,1,0, 0,1,0,
  1,0,0, 1,0,1, 1,1,1
],3));
test('durable face records are normalized',()=>{
  eq(normalizeFaceHighlight({
    target:'occ|duct', geometry:'geo_duct', faces:[4,2,4,-1,'3'], color:'#FF0000'
  }),{
    target:'occ|duct', geometry:'geo_duct', mesh:0, faces:[2,3,4], color:'#ff0000'
  },'durable face records are sorted, deduplicated, and normalized');
});

test('face highlight overlays',()=>{
  const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial());
  mesh.userData.cellVi=2;
  mesh.userData.geometryMeshIndex=0;
  const entry={geomId:'geo_duct',members:new Set([2]),meshes:[mesh]};
  const registry=new Map([['occ|duct',entry]]);
  const step={faceHighlights:[{target:'occ|duct',geometry:'geo_duct',faces:[0,1],color:'#ff0000'}]};
  eq(faceHighlightTargetKeys(step,2,registry),['occ|duct'],'highlight targets make a static step applicable to its variant');
  eq(faceHighlightTargetKeys(step,1,registry),[],'highlight targets do not leak to another variant');
  eq(syncFaceHighlights(step,2,registry).map(x=>x.faces),[2],'selected source faces render as an overlay mesh');
  eq(mesh.children.length,1,'the overlay follows its source occurrence transform');
  clearFaceHighlights(registry);
  eq(mesh.children.length,0,'step changes dispose the previous face overlay');
  syncFaceHighlights(step,2,registry);
  setSurfaces('configOn', true);
  eq(syncFaceHighlights(step,2,registry),[],'Configure refuses to apply operation face highlights');
  eq(mesh.children.length,0,'entering Configure clears any existing operation face highlight');
  setSurfaces('configOn', false);
  let unusedRegistryScans=0;
  clearFaceHighlights({forEach(){ unusedRegistryScans++; }} as unknown as import('./state-model.js').ModelFields['registry']);
  eq(unusedRegistryScans,0,'an empty face-highlight handoff never scans the project registry');
});

test('face-group catalog',()=>{
  const groupId='fg_01234567';
  const sequence={faceGroups:{format:'monolith-face-groups-v1',groups:{[groupId]:{geometry:'geo_duct',mesh:0,faces:[0,1]}}}};
  eq(must(resolveFaceGroup({geometry:'geo_duct',mesh:0,group:groupId},sequence),'the registered face group').faces,[0,1],
    'step references resolve through the geometry-level face-group catalog');
  setModel('FACE_GROUPS', {
    format:'monolith-face-groups-v1',
    groups:{fg_deadbeef:{geometry:'geo_duct',mesh:0,ranges:[[2,3],[8,1]]}}
  });
  eq(must(resolveFaceGroup({geometry:'geo_duct',mesh:0,group:'fg_deadbeef'},{faceGroups:{format:'monolith-face-groups-v1',groups:{}}}),'the imported face group').faces,
    [2,3,4,8],'compact imported face ranges expand to exact source triangles');
});

test('an inspection drawn through its carrier is the last thing drawn, over transparent parts too',()=>{
  const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial());
  mesh.userData.cellVi=2;
  mesh.userData.geometryMeshIndex=0;
  const registry=new Map([['occ|duct',{geomId:'geo_duct',members:new Set([2]),meshes:[mesh]}]]);
  const overlayOf=(through: boolean)=>{
    syncFaceHighlights({faceHighlights:[{target:'occ|duct',geometry:'geo_duct',faces:[0,1],color:'#ff0000',...(through?{through:true}:{})}]},2,registry);
    const overlay=must(mesh.children[0],'overlay') as unknown as {material:{depthTest:boolean;transparent:boolean};renderOrder:number};
    return {depthTest:overlay.material.depthTest,transparent:overlay.material.transparent,renderOrder:overlay.renderOrder};
  };
  // Through: no depth test, in the transparent pass, after every other transparent mesh.
  eq(overlayOf(true),{depthTest:false,transparent:true,renderOrder:THROUGH_RENDER_ORDER},'through');
  // Ordinary highlights stay depth-tested in the opaque pass.
  eq(overlayOf(false),{depthTest:true,transparent:false,renderOrder:20},'ordinary');
  clearFaceHighlights(registry);
});

test('a highlight on a part shows on the narration copies made from it',()=>{
  const part=(userData: Record<string, unknown>)=>{ const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial()); mesh.userData={cellVi:2,geometryMeshIndex:0,...userData}; return mesh; };
  const source=part({partKey:'occ|upright'});
  const copies=[part({partKey:'tmpdup|uprights',narrationSourceKey:'occ|upright'}),part({partKey:'tmpdup|uprights',narrationSourceKey:'occ|upright'})];
  const otherCopy=part({partKey:'tmpdup|uprights',narrationSourceKey:'occ|other'});
  const windowed=part({partKey:'tmpdup|context',narrationSourceKey:'occ|upright',narrationOwnedGeometry:true});
  const registry=new Map<string,import('./state.js').BuilderRegistryEntry>([
    ['occ|upright',{geomId:'geo_upright',members:new Set([2]),meshes:[source]}],
    ['tmpdup|uprights',{narrationOnly:true,narrationPatternId:'uprights',narrationSourceKeys:['occ|upright','occ|other'],members:new Set([2]),meshes:[...copies,otherCopy]}],
    ['tmpdup|context',{narrationOnly:true,narrationPatternId:'context',narrationSourceKeys:['occ|upright'],members:new Set([2]),meshes:[windowed]}],
  ]);
  const step={faceHighlights:[{target:'occ|upright',geometry:'geo_upright',faces:[0,1],color:'#ff2d20'}]};
  const applied=syncFaceHighlights(step,2,registry);
  eq(applied.map(row=>row.mesh===source?'part':'copy'),['part','copy','copy'],'the part and each of its copies is marked');
  eq([source,...copies].map(mesh=>mesh.children.length),[1,1,1],'each draws its own overlay');
  eq(otherCopy.children.length,0,'a copy of another part in the same pattern is not marked');
  eq(windowed.children.length,0,'a copy cut to a context window has other triangles and is not marked');
  eq(syncFaceHighlights(step,1,registry),[],'nor are copies in another variant');
  syncFaceHighlights(step,2,registry);
  clearFaceHighlights(registry);
  eq([source,...copies].map(mesh=>mesh.children.length),[0,0,0],'the next step clears the copies too');
});
