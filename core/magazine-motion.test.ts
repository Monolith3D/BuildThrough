import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  magazineFeed,
  magazineQueuePose,
} from './magazine-motion.js';

const eq=(actual: unknown,expected: unknown,message: string)=>assert.equal(JSON.stringify(actual),JSON.stringify(expected),message);

test('the feed of a waiting row',()=>{
  eq(magazineFeed(300,600,[[0,1],[600,1]]),0.5,'queue advances through the active install');
  eq(magazineFeed(150,600,[[0,1],[600,1]]),0.15625,'queued train shares the active install ease-in instead of jumping into linear motion');
  eq(magazineFeed(450,600,[[0,1],[600,1]]),0.84375,'queued train shares the active install ease-out before the slot handoff');
  eq(magazineFeed(600,600,[[0,12],[600,4]]),12,'one landing gives exactly what it frees');
  eq(magazineFeed(700,600,[[0,12],[800,4]]),12,'queue holds after landing when an intentional inter-slot gap remains');
  eq(magazineFeed(1100,600,[[0,12]]),12,'the next one stops at its contact pose');
  eq(magazineFeed(1100,600,[[0,12],[800,4]]),14,'next install advances the train by its own share');
});

test('the queue pose',()=>{
  const start: [number,number,number]=[0,0,20], finish: [number,number,number]=[0,0,0];
  const queued=magazineQueuePose(start,finish,15.5,0);
  eq(queued,[0,0,35.5],'queued part receives its geometry-aware staged offset');
  eq(magazineQueuePose(start,finish,0,0),start,'active first part keeps its authored start pose');
  eq(magazineQueuePose(start,finish,15.5,2.5),[0,0,33],'magazine feed advances the queued train during the active install');
  eq(magazineQueuePose(start,finish,8,5),[0,0,23],'one completed install closes the spread gap but retains bounding-box clearance');
  eq(magazineQueuePose(start,finish,8,12),start,'a line that moves up never takes a part past its own start');
  const queuedOne=magazineQueuePose(start,finish,8,3);
  const queuedTwo=magazineQueuePose(start,finish,15.5,3);
  eq(queuedTwo[2]-queuedOne[2],7.5,'queued parts preserve their geometry-aware separation while the train advances');
});
