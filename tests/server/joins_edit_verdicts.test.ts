// A write asked for `verdicts` also answers what a compile finds and whether the steps it changed can be seen.
//
// Run from the repository root (after the browser build): node --test tests/server/joins_edit_verdicts.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { CompileResult } from '../../server/joins/compile.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-edit-verdicts-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'written');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const { fixtureHandle } = await import('./joins_fixture.ts');
const { handle } = await import('../../server/joins/api.ts');
const { loadProject } = await import('../../server/joins/project.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');
const { compileGraph } = await import('../../server/joins/compile.ts');
const { seenAnew } = await import('../../server/joins/edit_verdicts.ts');
const { readGraph, storePaths } = await import('../../server/joins/store.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

interface Found { code: string; join?: string }
interface Verdicts { comparedWith: number | null; new: Found[]; fixed: string[]; carried: Found[]; firstMeasured?: Found[]; unread?: Found[]; cameras: { verdict: string; steps: number; failing: string[]; problemCounts: Record<string, number>; unread?: Found[] } }
const dataset = 'enclosure', corner = (id: string, where: string): object => ({ id, chapter: 'Prepare', rests: { face: 'BOTTOM', reason: 'the corner lies on its base' },
  base: { part: { name: '[a]_gusset_x12', in: where } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', where] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] });
const write = (own: { op: string } & Record<string, unknown>): Promise<Record<string, unknown>> => handle({ dataset, expectedRev: readGraph(dataset).rev, reason: 'Tests the verdicts.', ...own });
async function judged(own: { op: string } & Record<string, unknown>): Promise<Verdicts> {
  const answer = await write({ ...own, verdicts: true });
  assert.equal(answer['ok'], true, JSON.stringify(answer).slice(0, 600));
  const verdicts = answer['verdicts'] as Verdicts;
  assert.equal(verdicts.unread ?? verdicts.cameras.unread, undefined, JSON.stringify(verdicts).slice(0, 600));
  return verdicts;
}
const untitled = (found: Found[]): string[] => [...new Set(found.filter(({ code }) => /TITLE/.test(code)).map(({ join }) => join ?? ''))];

test('a write answers what it brought, what it mended and what was there, and looks at the steps it changed', { timeout: 120_000 }, async () => {
  const added = await fixtureHandle({ op: 'batch', dataset, expectedRev: 0, ops: [{ op: 'add', join: { id: 'back', chapter: 'Panels', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } }, { op: 'add', join: { id: 'fit_back', chapter: 'Panels', base: { result: 'rest' }, inputs: [{ result: 'back', how: { kind: 'place', dir: '+y', distance: 60 } }] } }, { op: 'add', join: corner('prep_rear', '*_Back') }] });
  assert.equal(added.ok, true, JSON.stringify(added).slice(0, 600));
  const plain = await write({ op: 'set-label', id: 'prep_rear', input: 0, label: 'Insert' }), file = storePaths(dataset).report;
  assert.equal(plain['ok'], true, JSON.stringify(plain).slice(0, 600));
  assert.equal('verdicts' in plain, false, 'only when asked');

  fs.writeFileSync(file, '{"open": 1, "graphRev": 1}');
  const brought = await judged({ op: 'batch', ops: [{ op: 'add', join: corner('prep_top', '*_Lid') }, { op: 'set-camera', id: 'prep_top', camera: { view: { var: 'no_view' }, zoom: { var: 'no_zoom' }, reason: 'Two unknown names.' } }] });
  assert.equal(brought.comparedWith, null, 'a stored report that cannot be read is none');
  assert.deepEqual(untitled(brought.new), ['prep_top']);
  assert.equal(brought.new.filter(({ code }) => code === 'VAR_UNRESOLVED').length, 2, 'two findings with one key are both told');
  assert.deepEqual([brought.fixed, brought.carried], [[], []]);
  assert.match(brought.cameras.verdict, /^(pass|fail)$/);
  assert.ok(brought.cameras.steps > 0);
  const played = brought.new.filter(({ code }) => code === 'REST_NOT_LARGEST'), rev = readGraph(dataset).rev;
  assert.deepEqual(played.map(({ join }) => join), ['back']);

  // The report as `build` stores it, without the played checks.
  const { open, lint, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8')) as { open: string[]; lint: object; graphRev: number };
  assert.equal(rest.graphRev, rev, 'the report is stored, so the next write compares with it');
  fs.writeFileSync(file, JSON.stringify({ ...rest, open: open.filter(key => !key.startsWith('REST_NOT_LARGEST')), lint: { ...lint, measured: { rests: 'not measured', played: 'not measured' } } }));
  const elsewhere = await judged({ op: 'set-label', id: 'prep_rear', input: 0, label: 'Threaded insert' });
  assert.equal(elsewhere.comparedWith, rev);
  assert.deepEqual([elsewhere.new, untitled(elsewhere.carried)], [[], []], 'what stands at a step the write left alone is not told again');
  assert.deepEqual(elsewhere.firstMeasured?.map(({ code }) => code), ['REST_NOT_LARGEST'], 'nor is it blamed on this write');

  const stage = (view: string): Promise<Verdicts> => judged({ op: 'set-presentation', presentation: { chapters: { Prepare: { camera: { view, reason: 'Shows the base.' } } } } });
  const below = await stage('BOTTOM'), still = await stage('FRONT+BOTTOM'), standing = still.carried.filter(({ code }) => code === 'VIEW_BELOW_BENCH');
  assert.ok(below.new.some(({ code }) => code === 'VIEW_BELOW_BENCH') && standing.length, JSON.stringify([below, still]).slice(0, 1500));
  assert.ok(still.cameras.steps > 0);

  const mended = await judged({ op: 'set-text', id: 'prep_top', title: 'Prepare the lid corner', copies: 'Prepare the other lid corners' });
  assert.ok(mended.fixed.some(key => /TITLE.*\|prep_top\|/.test(key)), JSON.stringify(mended).slice(0, 900));
  assert.deepEqual([mended.new, mended.carried.filter(({ code }) => code === 'VAR_UNRESOLVED').length], [[], 2]);
});

test('the steps that take their camera from the changed one are looked at too', async () => {
  const project = await loadProject(dataset), stored = readGraph(dataset), shown = (own: object): object => ({ ...own, reason: 'Shows the insert.' });
  type Scene = Partial<Pick<typeof stored, 'vars' | 'presentation' | 'joins' | 'positions'>>;
  const seen = (was: Scene, now: Scene, touched: string[] = []): string[] => {
    const [before, after] = [was, now].map(scene => compileGraph(buildModel(project, { ...stored, ...scene }))) as [CompileResult, CompileResult];
    return [...seenAnew(before, after, touched)].sort();
  };
  const guide = (presentation: object): Scene => ({ presentation: presentation }), rear = (camera: object): object => ({ steps: { prep_rear: { camera: shown(camera) } } });
  const zoom = (value: number): Scene => ({ ...guide(rear({ zoom: { var: 'close' } })), vars: { close: { type: 'zoom', value, why: 'Shows the insert.' } } as never });
  const both = ['prep_rear', 'prep_top'];
  assert.deepEqual(seen({}, {}, ['prep_top']), ['prep_top'], 'a label changes the picture of no other step');
  assert.deepEqual(seen(guide(rear({ view: 'FRONT' })), guide(rear({ view: 'TOP' }))), both, 'carried on from the join before');
  assert.deepEqual(seen(guide({ steps: { prep_top: { camera: shown({ view: 'FRONT' }) } } }), guide({ steps: { prep_top: { camera: shown({ view: 'TOP' }) } } })), ['prep_top'], 'never back to the join before');
  assert.deepEqual(seen(zoom(1.2), zoom(1.4)), both, 'a shared value');
  assert.deepEqual(seen(guide({}), guide({ home: 'TOP' })), ['back', 'fit_back', ...both], 'the home view');
  assert.deepEqual(seen(guide({}), guide({ chapters: { Prepare: { camera: shown({ view: 'TOP' }) } } })), both, 'the camera of the stage');
  assert.deepEqual(seen(guide(rear({ view: 'TOP' })), { ...guide({}), joins: stored.joins.filter(({ id }) => id !== 'prep_rear') }), ['prep_top'], 'a deleted join leaves its camera to nobody');
  const linked = (view: string): Scene => guide({ chapters: { Panels: { camera: shown({ orientationLink: { join: 'prep_rear', transform: 'identity' } }) } }, steps: { prep_rear: { camera: shown({ view }) } } });
  assert.deepEqual(seen(linked('FRONT'), linked('TOP')), ['back', 'fit_back', ...both], 'a stage linked to the step');
  const shared = (view: string): Scene => ({ ...guide({ steps: { back: { camera: shown({ view: { var: 'side' } }) }, prep_rear: { camera: shown({ view: { var: 'side' } }) } } }), vars: { side: { type: 'view', value: view, why: 'Shows the insert.' } } as never });
  assert.deepEqual(seen(shared('FRONT'), shared('TOP')), ['back', 'fit_back', ...both], 'a shared view in two stages, and the steps after each');
  const unnamed: unknown = stored.joins.map(join => { const { chapter: _chapter, ...own } = join; return join.id === 'fit_back' ? { ...own, base: { result: 'back' }, inputs: [{ result: 'rest', how: { kind: 'place', dir: '-y', distance: 60 } }] } : join; }), panels = (view: string): Scene => ({ ...guide({ chapters: { Panels: { camera: shown({ view }) } } }), joins: unnamed as typeof stored.joins });
  assert.deepEqual(seen(panels('FRONT'), panels('TOP')), ['back', 'fit_back'], 'a step whose stage comes from the unit it takes');
  assert.deepEqual(seen(guide({}), guide({ chapters: { Prepare: { cover: 'prep_top' } } })), ['prep_top'], 'the cover of the stage');
  const aimed = (selector: object): Scene => ({ ...guide(rear({ focus: [{ part: { position: 'aim' } }] })), positions: { aim: selector } });
  assert.deepEqual(seen(aimed({ name: '[a]_gusset_x12', in: ['*_Back'] }), aimed({ name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', '*_Back'] })), ['prep_rear'], 'a named place the camera looks at, up to the copies step, which has its own focus');
});

test('verdicts belongs to the whole write', async () => {
  const { rev } = readGraph(dataset);
  for (const own of [{ op: 'set-label', id: 'prep_top', input: 0, label: 'Nut', verdicts: 'yes' }, { op: 'batch', ops: [{ op: 'set-label', id: 'prep_top', input: 0, label: 'Nut', verdicts: true }] }]) {
    const answer = await write(own);
    assert.equal(answer['ok'], false);
    assert.equal((answer['problems'] as Found[])[0]?.code, 'BAD_SHAPE');
  }
  assert.equal(readGraph(dataset).rev, rev, 'nothing was written');
});
