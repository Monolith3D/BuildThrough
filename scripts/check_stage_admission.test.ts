import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageAdmissionReport } from './check_stage_admission.ts';
const { bootHeadlessBuilder } = await import('../server/frames/headless_builder.ts');
const { MODEL_STATE } = await import('../core/state-model.js');

const fixture = JSON.parse(readFileSync(new URL('../core/cart-carry.fixture.json', import.meta.url), 'utf8')).builds;
const cwd = process.cwd(), work = mkdtempSync(join(tmpdir(), 'monolith-stage-admission-'));
const project = join(work, 'variants', 'projects', 'fixture');
mkdirSync(project, {recursive: true});
mkdirSync(join(work, 'variants', '_settings'), {recursive: true});
const matrix = structuredClone(fixture.matrix);
matrix.rows.forEach((row: {name: string}) => Object.assign(row, {sourceType: 'cad-subassembly', sourcePath: 'Right corner+' + row.name}));
writeFileSync(join(project, 'manifest.json'), JSON.stringify(fixture.manifest));
writeFileSync(join(project, 'decision_matrix.json'), JSON.stringify(matrix));
writeFileSync(join(work, 'variants', '_settings', 'builder.json'), '{}');
process.chdir(work);
after(() => { process.chdir(cwd); rmSync(work, {recursive: true, force: true}); });

function document(staticIntroduction = false) {
  const doc = structuredClone(fixture.sequence), seq = doc.seq;
  seq.steps = seq.steps.slice(0, 1); seq.stageOrder = ['bench']; seq.carts = [];
  seq.stageTimelines = {bench: seq.stageTimelines.bench};
  const stage = seq.stageTimelines.bench;
  stage.segments = stage.segments.slice(0, 1);
  const segment = stage.segments[0];
  segment.sets = [];
  segment.bridgeBefore.visibility.reveal = ['a_fl'];
  segment.tracks = staticIntroduction ? [] : [{id: 'move-fl', target: 'a_fl#motion', channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, -30], to: [0, 0, 0]}];
  return doc;
}
const report = (doc: unknown) => stageAdmissionReport('fixture', bootHeadlessBuilder('fixture', {sequenceDoc: doc}));

test('a moved atom applies only to configurations containing its occurrences', () => {
  const result = report(document());
  assert.equal(result.configurations, 2); assert.equal(result.errors, 0);
  assert.deepEqual(result.rows.map(row => [row.code, row.stages.bench]), [
    ['FL', {applies: true, admitted: 1, displayed: 1}],
    ['FI', {applies: false, admitted: 0, displayed: 0}],
  ]);
});
test('static introductions retain their actual admitted and displayed counts', () => {
  const result = report(document(true));
  assert.equal(result.errors, 0);
  assert.deepEqual(result.rows[0]?.stages.bench, {applies: false, admitted: 1, displayed: 1});
  assert.deepEqual(result.rows[1]?.stages.bench, {applies: false, admitted: 0, displayed: 0});
});
test('a selected moved occurrence with missing variant geometry still reports an owed guide', () => {
  const boot = bootHeadlessBuilder('fixture', {sequenceDoc: document()});
  const occurrence = MODEL_STATE.registry.get('occ|b1'); assert.ok(occurrence);
  assert.ok(occurrence.members);
  occurrence.members.clear();
  const result = stageAdmissionReport('fixture', boot);
  assert.equal(result.errors, 1);
  assert.deepEqual(result.findings.map(finding => finding.codes), [['FL']]);
});
test('carrier stages follow the current configured occurrence membership', () => {
  const result = report(structuredClone(fixture.sequence));
  assert.equal(result.errors, 0);
  assert.deepEqual(result.rows.map(row => [row.code, row.stages.side?.applies]), [['FL', true], ['FI', false]]);
});
test('an admitted follower with an excluded head remains a chain error', () => {
  const doc = document(), seq = doc.seq, head = seq.stageTimelines.bench.segments[0];
  head.tracks[0].target = 'a_fi'; head.bridgeBefore.visibility.reveal = ['a_fi'];
  const follower = structuredClone(head); follower.stepKey = 's2';
  follower.tracks[0].target = 'a_fl'; follower.bridgeBefore.visibility.reveal = ['a_fl'];
  seq.steps.push({...seq.steps[0], key: 's2', id: 's2', continues: true});
  seq.stageTimelines.bench.segments.push(follower);
  const result = report(doc);
  assert.equal(result.errors, 1);
  assert.deepEqual(result.chainFindings.map(finding => [finding.key, finding.headKey, finding.codes]), [['s2', 's1', ['FL']]]);
});
