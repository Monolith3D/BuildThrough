import { test } from 'node:test';
import assert from 'node:assert/strict';

/** Browser storage that refuses to hold more than `room` characters. */
class Storage {
  [key: string]: unknown;
  constructor(room: number) { Object.defineProperty(this, 'room', { value: room }); }
  getItem(key: string) { return Object.hasOwn(this, key) ? this[key] as string : null; }
  removeItem(key: string) { delete this[key]; }
  setItem(key: string, value: string) {
    const others = Object.keys(this).filter(name => name !== key).reduce((sum, name) => sum + (this[name] as string).length, 0);
    if (others + value.length > (this['room'] as number)) throw new Error('QuotaExceededError');
    this[key] = value;
  }
}
Object.assign(globalThis, {
  location: { search: '', pathname: '/builder.html', hash: '', hostname: 'build.example.org', href: 'https://build.example.org/builder.html' },
  document: { documentElement: { dataset: { builderBundle: 'a'.repeat(64) } } },
});
const { setMatrix } = await import('./state-matrix.js');
const { setConfiguration } = await import('./state-configuration.js');
const { setProject } = await import('./state-project.js');
const { GUIDE_STATE } = await import('./state-guide.js');
const { guideOf, openTestGuide } = await import('./guide.support.ts');
const { currentBuildId } = await import('./config-resolve.js');
const { storeCovers, storedCoversOf } = await import('./consumer-thumbs.js');
const { must } = await import('./checked.js');

const sizes = ['S', 'SX'], matrix = { version: 1, sections: [], axes: [{ id: 'size', label: 'Size', values: sizes.map(code => ({ code, label: code })) }], rows: [] };
const guide = guideOf([{ stage: 'Base', id: 'base', opens: [], shows: ['a'] }], { rev: 4 });
const open = (project: string, lamp: string) => {
  setMatrix('MAT', { ...matrix, axes: [], combination: { members: ['desk', 'lamp'].map(id => ({ id, label: id, matrix })), pairs: [], field: name => name } });
  setConfiguration('treeCfg', { 'desk.size': 'S', 'lamp.size': lamp });
  setProject('projKey', project);
  openTestGuide(guide);
};
const keep = (picture: string, size = '') => { storeCovers(`${currentBuildId()}~Label|guide:4|size:${size}|pages:1`, { Base: picture }); };
const covers = (project: string) => storedCoversOf(project, must(GUIDE_STATE.OPEN, 'guide'))['Base'];

test('the stage covers of every guide in a build are kept, and never shown in another build', () => {
  Object.assign(globalThis, { sessionStorage: new Storage(1000) });
  open('desk', 'S');
  keep('first');
  keep('desk', '300');
  open('lamp', 'S');
  keep('lamp');
  assert.deepEqual([covers('desk'), covers('lamp')], ['desk', 'lamp'], 'the last covers of each guide');
  open('desk', 'SX');
  assert.deepEqual([covers('desk'), covers('lamp')], [undefined, undefined], 'a build with a longer code');
  keep('other');
  open('lamp', 'S');
  assert.deepEqual([covers('desk'), covers('lamp')], [undefined, undefined], 'a build whose code starts the same');
});

test('when the browser has no more room, the covers of the open guide replace the others', () => {
  Object.assign(globalThis, { sessionStorage: new Storage(40) });
  open('desk', 'S');
  keep('d'.repeat(15));
  open('lamp', 'S');
  keep('l'.repeat(15));
  assert.deepEqual([covers('desk'), covers('lamp')], [undefined, 'l'.repeat(15)]);
});
