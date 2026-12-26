import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/studio.html' }) as unknown as Location;
globalThis.localStorage = ({ getItem: () => null, setItem: () => {}, removeItem: () => {} }) as unknown as Storage;

const { isProjectEnabled, isProjectShipped, projectDefaultEnabled } = await import('./project-availability.js');
const { DATASETS, emptyDataset } = await import('./datasets.js');
const { setSettings } = await import('./state-settings.js');

test('availability follows the project defaults', () => {
  assert.equal(projectDefaultEnabled('__missing_project__'), false);
  assert.equal(isProjectEnabled('__missing_project__'), false);
  const added = { shown: emptyDataset(), other: emptyDataset() }, ids = [...Object.keys(added), 'missing'];
  Object.assign(DATASETS, added);
  assert.deepEqual(ids.map(id => [projectDefaultEnabled(id), isProjectEnabled(id)]), [[true, true], [true, true], [false, false]]);
  setSettings('BUILDER_SETTINGS', { version: 1, _rev: 0, projectAvailability: { shown: false }, phaseSurfaces: {}, cfgCameraDir: null });
  assert.deepEqual(ids.map(isProjectEnabled), [false, true, false], 'the settings of a site decide');
  globalThis.location = ({ search: '', hostname: 'localhost' }) as unknown as Location;
  assert.deepEqual(ids.map(id => [isProjectEnabled(id), isProjectShipped(id)]), [[true, false], [true, true], [false, false]], 'a review on this computer shows what the projects say');
});
