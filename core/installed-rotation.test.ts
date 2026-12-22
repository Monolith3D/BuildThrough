// Installed rotations: in a chapter no join graph made, a part an earlier stage installed enters a
// later stage in the rotation it was installed in, whatever that stage's stored entry scene says.
// The X-endstop T-nuts entered Y endstop in their untwisted drop-in pose because that entry scene was
// copied from the start of X endstop. A part no earlier stage installed keeps its stored rotation, and
// stored entry offsets (a bench stage moving whole assemblies out) are untouched. A chapter compiled from its graph
// holds the rotation a part has when the chapter first shows it, so there the stored one always stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/studio.html'}) as unknown as Location;

const { canonicalSequence, hydrateTimelineRuntime, timelineRecord }=await import('./stage-timeline.js');
const { must }=await import('./checked.js');
type TimelineTrack=import('./stage-timeline.js').TimelineTrack;

const TURNED=[0,Math.SQRT1_2,0,Math.SQRT1_2];
const segment=(stepKey: string,tracks: TimelineTrack[]=[])=>({kind:'step',stepKey,durationMs:500,visibility:{reveal:[],hide:[]},tracks,behaviors:{},focusEffective:[]});
const seq={
  timelineVersion:1, stageOrder:['x','y'], roleGroup:{}, groups:[{id:'grp_nut',members:['occ|nut']},{id:'grp_new',members:['occ|new']}],
  steps:[{key:'x1',title:'Twist the T-nut',stageId:'x',group:'X'},{key:'y1',title:'Insert the next T-nut',stageId:'y',group:'Y'}],
  stageTimelines:{
    // X endstop: the T-nut starts turned and is twisted to its installed (identity) rotation.
    x:{version:1,id:'x',label:'X',initial:{visible:['occ|nut'],pose:{},rotation:{'occ|nut':TURNED},rotationPivot:{'occ|nut':[0,0,0]}},
      segments:[segment('x1',[{id:'t1',target:'occ|nut',channel:'rotation',set:'grp_nut',startMs:0,durationMs:500,from:TURNED,to:[0,0,0,1]}])]},
    // Y endstop: its stored entry scene still carries the turned rotation, shows the nut 10 mm out
    // (a bench offset, which stays), and a new part that is turned on purpose.
    y:{version:1,id:'y',label:'Y',initial:{visible:['occ|nut','occ|new'],pose:{'occ|nut':[10,0,0]},rotation:{'occ|nut':TURNED,'occ|new':TURNED},rotationPivot:{'occ|nut':[0,0,0],'occ|new':[0,0,0]}},
      segments:[segment('y1')]}
  }
};
test('installed rotations carry into later stages',()=>{
  const hydrated=hydrateTimelineRuntime(canonicalSequence(JSON.parse(JSON.stringify(seq)) as import('./stage-timeline.js').TimelineSequence));
  const x=must(timelineRecord(hydrated,0),'the X endstop record'), y=must(timelineRecord(hydrated,1),'the Y endstop record');
  assert.ok(JSON.stringify(x.start.rotation['occ|nut'])===JSON.stringify(TURNED),'the stage that installs the T-nut still starts it turned');
  assert.ok(!y.start.rotation['occ|nut'],'a later stage shows the installed T-nut in its installed rotation, not the stored turned one');
  assert.ok(JSON.stringify(y.start.pose['occ|nut'])===JSON.stringify([10,0,0]),'the later stage keeps its stored entry offset (bench positions stay authored)');
  assert.ok(JSON.stringify(y.start.rotation['occ|new'])===JSON.stringify(TURNED),'a part no earlier stage installed keeps its stored rotation');
});
test('a part finished in one chapter starts the next one turned over when a graph made that chapter',()=>{
  for(const made of [{joinGraphRev:7},{stages:{y:{joinGraphRev:7}}}])for(const mode of ['authoring','reader'] as const){
    const compiled={...structuredClone(seq),authority:{version:1,authoring:'sequence',...made}} as unknown as import('./stage-timeline.js').TimelineSequence;
    const y=must(timelineRecord(hydrateTimelineRuntime(compiled,{mode}),1),'the Y endstop record');
    assert.deepEqual(y.start.rotation['occ|nut'],TURNED,mode);
    assert.deepEqual(y.finish.rotation['occ|nut'],TURNED,mode);
  }
});
