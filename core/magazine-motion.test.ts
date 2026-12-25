import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  magazineFeed,
  magazineQueuePose,
  magazineQueuePlan,
} from './magazine-motion.js';

const eq=(actual: unknown,expected: unknown,message: string)=>assert.equal(JSON.stringify(actual),JSON.stringify(expected),message);

test('the feed of a waiting row',()=>{
  eq(magazineFeed(300,600,[0,600]),0.5,'queue advances through the active install');
  eq(magazineFeed(150,600,[0,600]),0.15625,'queued train shares the active install ease-in instead of jumping into linear motion');
  eq(magazineFeed(450,600,[0,600]),0.84375,'queued train shares the active install ease-out before the slot handoff');
  eq(magazineFeed(600,600,[0,600]),1,'one landing completes exactly one queue pitch');
  eq(magazineFeed(700,600,[0,800]),1,'queue holds after landing when an intentional inter-slot gap remains');
  eq(magazineFeed(1100,600,[0]),1,'the next one stops at its contact pose');
  eq(magazineFeed(1100,600,[0,800]),1.5,'next install advances the train from the next magazine pitch');
});

test('the queue plan and geometry-aware staging',()=>{
  const queueRow=(low: number,high: number,travel=[0,0,-30]): import('./magazine-motion.js').MagazineQueueRow=>({travel,boxes:[[[0,0,low],[1,1,high]]]});
  eq(magazineQueuePlan([queueRow(28,34),{travel:[0,0,-30],boxes:[[[0,0,33],[1,1,35]],[[0,0,35],[1,1,37]]]}],6),
    [{min:-34,max:-28,offset:0},{min:-37,max:-33,offset:7}], 'whole group bounds define one shared offset');
  eq(magazineQueuePlan([queueRow(28,34),queueRow(35,37)],6)?.[1]?.offset,5,'absent members do not enlarge the queue');
  eq(magazineQueuePlan([queueRow(28,34),queueRow(33,35),queueRow(35,37,[0,0,30])],6),null,
    'a later opposing row disables the complete queue');
  eq(magazineQueuePlan([queueRow(28,34),{travel:[0,0,-30],boxes:[]}],6),null,'missing geometry cannot fabricate clearance');
  eq(magazineQueuePlan([queueRow(28,34,[0,0,0])],6),null,'rotation-only rows do not form a translation queue');
  eq(magazineQueuePlan([queueRow(-1,1),queueRow(-2,2),queueRow(-0.5,0.5)],5)?.map(({offset})=>offset),[0,8,15.5],'staging includes adjacent bounding-box thickness plus the authored spread gap');
});

test('the queue pose',()=>{
  const start: [number,number,number]=[0,0,20], finish: [number,number,number]=[0,0,0];
  const queued=magazineQueuePose(start,finish,15.5,0);
  eq(queued,[0,0,35.5],'queued part receives its geometry-aware staged offset');
  eq(magazineQueuePose(start,finish,0,0),start,'active first part keeps its authored start pose');
  eq(magazineQueuePose(start,finish,15.5,2.5),[0,0,33],'magazine feed advances the queued train during the active install');
  eq(magazineQueuePose(start,finish,8,5),[0,0,23],'one completed install closes the spread gap but retains bounding-box clearance');
  eq(magazineQueuePose(start,finish,8,12),[0,0,16],'queue may advance past the raw authored pose when bounding-box contact requires it');
  const queuedOne=magazineQueuePose(start,finish,8,3);
  const queuedTwo=magazineQueuePose(start,finish,15.5,3);
  eq(queuedTwo[2]-queuedOne[2],7.5,'queued parts preserve their geometry-aware separation while the train advances');
});
