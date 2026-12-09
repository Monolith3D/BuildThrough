import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/studio.html' }) as unknown as Location;
globalThis.localStorage = ({ getItem: () => null, setItem: () => {}, removeItem: () => {} }) as unknown as Storage;

const { isProjectEnabled, projectDefaultEnabled } = await import('./project-availability.js');

test('availability follows the project defaults', () => {
  assert.equal(projectDefaultEnabled('__missing_project__'), false);
  assert.equal(isProjectEnabled('__missing_project__'), false);
});
