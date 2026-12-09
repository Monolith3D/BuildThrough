import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {ephemeralRunDir, FullOutputCapExceeded} from '../../server/check_output.ts';
import {writeSceneTransport, readSceneTransport} from '../../server/frames/scene_transport.ts';

test('a complete camera scene crosses the backend in bounded geometry groups without losing blockers', () => {
  const dir = ephemeralRunDir('scene-transport-test');
  try {
    const file = path.join(dir, 'scene.json'), cap = 4000;
    const geometry = (offset: number) => ({positions: Array.from({length: 180}, (_, i) => i / 7 + offset), indices: [0, 1, 2], bounds: [[0, 0, 0], [9, 9, 9]]});
    const scene = {schemaVersion: 2, geometries: [geometry(0), geometry(3)], states: [{geometry: 0, occurrence: 'subject'}, {geometry: 1, occurrence: 'blocker'}], cases: [{start: [0, 1], finish: [0, 1]}]};
    assert.ok(Buffer.byteLength(JSON.stringify(scene)) > cap);
    writeSceneTransport(file, cap, scene);
    for (const name of fs.readdirSync(dir)) assert.ok(fs.statSync(path.join(dir, name)).size <= cap, name);
    assert.deepEqual(readSceneTransport(file), scene);
    assert.deepEqual(fs.readdirSync(dir), [], 'consuming a scene removes every transport piece');
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('a geometry group that exceeds its cap refuses and removes every earlier piece', () => {
  const dir = ephemeralRunDir('scene-transport-test');
  try {
    assert.throws(() => writeSceneTransport(path.join(dir, 'scene.json'), 500, {geometries: [{positions: [0, 1, 2]}, {positions: Array.from({length: 1000}, (_, i) => i)}]}), FullOutputCapExceeded);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('a missing geometry group cannot yield a partial scene and consumption cleans the remaining pieces', () => {
  const dir = ephemeralRunDir('scene-transport-test');
  try {
    const file = path.join(dir, 'scene.json');
    writeSceneTransport(file, 1000, {geometries: [{positions: [0, 1, 2]}, {positions: [3, 4, 5]}], cases: []});
    fs.unlinkSync(`${file}.geometry-1.json`);
    assert.throws(() => readSceneTransport(file), /ENOENT/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
