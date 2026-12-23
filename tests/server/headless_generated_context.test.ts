import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DrawnThing, Guide } from '../../core/guide.ts';
globalThis.location = { search: '', pathname: '/builder.html' } as Location;
const { ensureNodePluginsLoaded } = await import('../../server/plugin_runtime.ts');
await ensureNodePluginsLoaded();
const { bootHeadlessBuilder } = await import('../../server/frames/headless_builder.ts');
const { registerContextGenerator } = await import('../../core/project-plugins.ts');
const { guideOf } = await import('../../core/guide.support.ts');
const { pages } = await import('../../core/state-guide.ts');
const { MODEL_STATE } = await import('../../core/state-model.ts');
const { headlessProject } = await import('./headless_project.support.ts');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'headless-generated-context-')), manifest = headlessProject(root);
after(() => fs.rmSync(root, { recursive: true, force: true }));
registerContextGenerator({
  id: 'synth-context', smartKind: 'synth-context', normalizeDeclared: () => ({ problems: [] }),
  specProblems: spec => (spec as { region?: { at?: unknown } } | null)?.region?.at === 'rear-right' ? [] : ['region.at must be rear-right'],
  resolveSample: () => ({ ok: true, input: {}, box: { min: [-20, -20, -10], max: [20, 20, 10] }, subject: false }),
  compileRecord: () => ({ initialState: 'context', context: {} }),
  clipWindow: () => ({ min: [-20, -20, -10], max: [20, 20, 10] }),
});
const key = 'synth-context|inline-view';
/** One page that shows nothing but a context the guide draws itself, in the FL builds. */
const boot = (own: Partial<DrawnThing> = {}) => {
  const guide: Guide = guideOf([{ id: 'work', stage: 'Work', title: 'Prepare the corner', shows: [key] }], { cells: { [key]: { type: { FL: 'need' } } }, drawn: [{ key, id: 'inline-view', kind: 'synth-context', descriptor: 'synth-context', role: 'narration', initialState: 'context', context: { region: { at: 'rear-right' } }, ...own }] });
  return bootHeadlessBuilder('fixture', { root, guide, smartObjects: { format: 'monolith-smart-objects-v1', descriptors: {} } });
};

test('a context the guide carries needs no descriptor of the project, and its page plays in the builds that have it', () => {
  const builder = boot();
  assert.ok(MODEL_STATE.registry.has(key));
  assert.deepEqual(builder.manifest, manifest);
  const played = builder.configs.map(config => { builder.applyCode(builder.codeOf(config)); return [config['type'] === 'FL', pages().length > 0]; });
  assert.ok(played.some(([has]) => has) && played.some(([has]) => !has));
  for (const [has, plays] of played) assert.equal(plays, has);
});

test('an invalid or missing context, or a thing without its descriptor, is not drawn', () => {
  for (const own of [{ context: null }, { context: {} }, { context: { region: { at: 'invalid' } } }, { kind: 'belt', context: undefined }]) {
    boot(own);
    assert.equal(MODEL_STATE.registry.has(key), false, JSON.stringify(own));
  }
});
