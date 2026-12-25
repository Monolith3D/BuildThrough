// What a change of a graph makes different (server/joins/changes.ts), and that every answer covers the whole guide.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handle } from '../../server/joins/api.ts';
import { checkCounters } from '../../server/joins/check.ts';
import { appendReportReceipt } from '../../server/joins/history.ts';
import { proofInputIdentity } from '../../server/joins/inputs.ts';
import type { Graph } from '../../server/joins/model.ts';
import { loadProject } from '../../server/joins/project.ts';
import { enableBackgroundProof, proofIdle, proofQueue, runProof, scheduleProof } from '../../server/joins/proof.ts';
import { commitGraph, storePaths } from '../../server/joins/store.ts';
import { smartDescriptor } from '../../server/joins/util.ts';

type Obj = Record<string, unknown>;

interface Harness { dataset: string; root: string; rev: () => number; run: (req: Obj) => Promise<Obj & { ok: boolean }>; close: () => void }
/**
 * A project of its own in a scratch folder: a bracket (one of two, by the side), a cap and a collar on a plate, and far
 * away an insert (one of two) in its housing. Four builds, three joins.
 */
function harness(): Harness {
  const dataset = 'changes-harness', root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-changes-')), model = path.join(root, 'project', 'model');
  const json = (file: string, doc: unknown): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(doc)); };
  const parts: [occ: string, group: string, at: number[], half: number[]][] = [
    ['occ_base', 'Main:1', [0, 0, 0], [10, 10, 5]], ['occ_opt_a', 'OptA:1', [0, 0, 15], [5, 5, 5]], ['occ_opt_b', 'OptB:1', [0, 0, 15], [5, 5, 5]], ['occ_cap', 'Main:1', [0, 0, 26], [5, 5, 3]], ['occ_collar', 'Main:1', [0, 0, 34], [5, 5, 2]],
    ['occ_far_base', 'Far:1', [500, 500, 0], [10, 10, 5]], ['occ_far_x', 'FarX:1', [500, 500, 15], [5, 5, 5]], ['occ_far_y', 'FarY:1', [500, 500, 15], [5, 5, 5]],
  ];
  json(path.join(root, 'project', 'project.json'), { format: 'builder-project-v1', id: dataset, registry: { projectLabel: 'Changes', label: 'Changes', instanced: true }, settings: {} });
  json(path.join(model, 'manifest.json'), { main: { doc: dataset, variant: dataset, objects: {}, parts: parts.map(([occId, group, [x = 0, y = 0, z = 0]]) => ({ occId, geomId: `geo_${occId}`, componentId: `cmp_${occId}`, name: occId, comp: occId, rel: [group, `${occId}:1`], path: `Root:1+${group}+${occId}:1`, m: [1, 0, 0, x / 10, 0, 1, 0, y / 10, 0, 0, 1, z / 10, 0, 0, 0, 1], c: [x, y, z] })) } });
  json(path.join(model, 'appearances.json'), {});
  fs.writeFileSync(path.join(model, 'shared.glb'), '');
  json(path.join(model, 'derived', 'bbox_index.json'), { format: 'monolith-studio-bbox-index-v2', geometries: Object.fromEntries(parts.map(([occ, , , half]) => [`geo_${occ}`, { objects: [], nodes: [], bounds: [half.map(v => -v), half], extentsMm: half.map(v => v * 2), vertices: 8, triangles: 12 }])) });
  const axes = { side: { A: 'occ_opt_a', B: 'occ_opt_b' }, far: { X: 'occ_far_x', Y: 'occ_far_y' } };
  json(path.join(model, 'decision_matrix.json'), {
    version: 1, dimensions: [], sections: [{ id: 'OPT', label: 'Options' }, { id: 'PARTS', label: 'Parts' }],
    axes: Object.entries(axes).map(([id, codes]) => ({ id, label: id, values: Object.keys(codes).map((code, i) => ({ code, label: code, ...(i ? {} : { default: true }) })) })),
    rows: Object.entries(axes).flatMap(([axis, codes]) => Object.entries(codes).flatMap(([code, occ]) => [
      { id: `opt_${axis}_${code}`, name: `option:${axis}.${code}`, section: 'OPT', kind: 'option', optAxis: axis, optCode: code, cells: {} },
      { id: `sub_${axis}_${code}`, name: occ, section: 'PARTS', kind: 'subassembly', occurrences: [occ], cells: { [axis]: Object.fromEntries(Object.keys(codes).map(other => [other, other === code ? 'need' : 'out'])) } },
    ])),
  });
  const env: Record<string, string> = { BUILDER_PROJECTS: 'project', JOINS_STORE_DIR: 'store', JOINS_SEQUENCE_DIR: 'served', MONOLITH_STUDIO_REVISION_DIR: 'revs', MONOLITH_STUDIO_STATE_ROOT: 'state' };
  const saved = Object.keys(env).map(name => [name, process.env[name]] as const);
  for (const [name, own] of Object.entries(env)) process.env[name] = path.join(root, own);
  const place = (occ: string[], distance: number) => ({ part: { occ }, how: { kind: 'place', dir: '+z', distance } });
  const graph = {
    format: 'monolith-join-graph-v2', dataset, rev: 0, positions: {}, presentation: { steps: { mount: { title: 'Fit the bracket and cap' }, cap_lock: { title: 'Seat the collar' }, far_mount: { title: 'Mount the far insert' } } },
    joins: [
      { id: 'mount', verb: 'join', chapter: 'Main Assembly', base: { part: { occ: ['occ_base'] } }, inputs: [place(['occ_opt_a', 'occ_opt_b'], 20), place(['occ_cap'], 25)] },
      { id: 'cap_lock', verb: 'join', chapter: 'Main Assembly', base: { result: 'mount' }, inputs: [place(['occ_collar'], 15)] },
      { id: 'far_mount', verb: 'join', chapter: 'Far Module', base: { part: { occ: ['occ_far_base'] } }, inputs: [place(['occ_far_x', 'occ_far_y'], 20)] },
    ],
  } as unknown as Graph;
  let { rev } = commitGraph(dataset, 0, () => graph, { op: 'fixture', reason: 'Seed the harness.' });
  return {
    dataset, root, rev: () => rev,
    async run(req) {
      const answer = await handle({ dataset, ...req } as Parameters<typeof handle>[0]);
      if (answer.ok && typeof answer['rev'] === 'number') rev = answer['rev'];
      return answer;
    },
    close() {
      for (const [name, value] of saved) if (value === undefined) delete process.env[name]; else process.env[name] = value;
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
/** A test on a harness of its own. */
const onHarness = (name: string, work: (h: Harness) => Promise<void>): void => { void test(name, async () => { const h = harness(); try { await work(h); } finally { h.close(); } }); };
const ran = async (h: Harness, req: Obj): Promise<Obj> => { const answer = await h.run(req); assert.equal(answer.ok, true, JSON.stringify(answer['problems'] ?? answer['error'])); return answer; };
const retitle = (h: Harness, title: string): Promise<Obj> => ran(h, { op: 'set-text', id: 'mount', title, expectedRev: h.rev(), reason: 'An edit of one join' });

onHarness('a full gate checks the graph once, and every physical input is part of the identity of the proof', async h => {
  const savedCadRoot = process.env['JOINS_CAD_SOURCE_ROOT'];
  try {
    const beforeFresh = checkCounters.fresh;
    await ran(h, { op: 'gate' });
    assert.equal(checkCounters.fresh - beforeFresh, 1, 'one check for the invariants and the guide');

    const project = await loadProject(h.dataset);
    const baseId = proofInputIdentity(project);
    assert.equal(proofInputIdentity(project), baseId, 'memoized proofInputIdentity is stable when inputs are unchanged');

    const cadRoot = h.root;
    const stepFile = path.join(cadRoot, 'part.step');
    const stepContent = 'ISO-10303-21;\nEND-ISO-10303-21;\n';
    fs.writeFileSync(stepFile, stepContent);
    const stepSha = crypto.createHash('sha256').update(stepContent).digest('hex');
    const modelDir = path.join(cadRoot, 'project', 'model');
    fs.writeFileSync(path.join(modelDir, 'cad_sources.json'), JSON.stringify({
      schema: 'studio-cad-sources-v1',
      files: { 'part.step': { name: 'part.step', sha256: stepSha } },
      occurrences: { occ_base: { file: 'part.step', path: 'Root:1+BasePlate:1' } },
    }));
    process.env['JOINS_CAD_SOURCE_ROOT'] = cadRoot;
    const withCad = proofInputIdentity(project);
    assert.notEqual(withCad, baseId, 'adding cad_sources.json and CAD root invalidates memoized sources');
    assert.equal(proofInputIdentity(project), withCad, 'memoized native CAD sources stay stable');

    fs.writeFileSync(stepFile, stepContent + '/* edited */\n');
    assert.notEqual(proofInputIdentity(project), withCad, 'editing a discovered CAD STEP file invalidates proofInputIdentity');

    // What is drawn beside the parts, and the files of a part borrowed for a picture.
    const write = (file: string, text: string): string => { const target = path.join(h.root, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text); return crypto.createHash('sha256').update(text).digest('hex'); };
    const identity = async (): Promise<string> => proofInputIdentity(await loadProject(h.dataset)), seen = [await identity()], differs = async (what: string): Promise<void> => { const now = await identity(); assert.ok(!seen.includes(now), what); assert.equal(await identity(), now, what); seen.push(now); };
    const belt = { kind: 'belt', states: { loose: {} } }, objects = (descriptors: Obj): string => write('project/model/smart_objects.json', JSON.stringify({ format: 'monolith-smart-objects-v1', descriptors }));
    const states = async (): Promise<string[]> => Object.keys(smartDescriptor(await loadProject(h.dataset), 'belt')?.states ?? {});
    objects({ belt });
    await differs('a drawn belt');
    assert.deepEqual(await states(), ['loose']);
    objects({ belt: { ...belt, states: { tight: {} } } });
    await differs('another state of it');
    assert.deepEqual(await states(), ['tight'], 'read again, not remembered');
    const flat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], library = write('library.glb', 'shapes'), asset = (label: string): string => write('project/assets/tool/asset.json', JSON.stringify({
      format: 'monolith-scene-asset-v1', id: 'tool', label, source: { file: 'tool.step', sha256: write('tool.step', stepContent) }, library: `variants/library/tool/shared.${library}.glb`, credit: { id: 'source', name: 'Source', source: 'https://example.org/source', licence: 'MIT', licenseUrl: 'https://example.org/license' },
      parts: [{ id: 'occ_0123456789abcdefabcd', geomId: 'geo_0123456789abcdef', comp: 'tool', name: 'Tool', path: 'Tool+Body', m: flat, bounds: [[-5, -5, -5], [5, 5, 5]] }],
    }));
    write(`project/assets/tool/shared.${library}.glb`, 'shapes');
    asset('Tool');
    objects({ own: { kind: 'asset', role: 'narration', asset: 'variants/library/tool/asset.json', label: 'Tool', registration: flat } });
    await differs('a borrowed part');
    asset('Another tool');
    await differs('its description');
    write('tool.step', stepContent + '/* edited */');
    await differs('its CAD');
    // Parts of another project: the CAD that one names for them counts too.
    const donor = (file: string, doc: unknown): string => write(`donor/${file}`, JSON.stringify(doc)), sources = (own: string): string => donor('model/cad_sources.json', { schema: 'studio-cad-sources-v1', files: { 'part.step': { name: 'part.step', sha256: write('part.step', stepContent) } }, occurrences: { occ_d0: { file: 'part.step', path: own } } });
    donor('project.json', { format: 'builder-project-v1', id: 'donor', registry: { project: 'donor', projectLabel: 'Donor', label: 'Donor', instanced: true }, settings: {} });
    donor('model/manifest.json', { main: { doc: 'donor', variant: 'donor', objects: {}, parts: [{ occId: 'occ_d0', geomId: 'geo_d0', componentId: 'cmp_d0', name: 'Block', comp: 'Block', rel: ['Main:1', 'Block:1'], path: 'Root:1+Main:1+Block:1', m: flat }] } });
    donor('model/appearances.json', {});
    donor('model/decision_matrix.json', { version: 1, dimensions: [], sections: [], axes: [], rows: [] });
    donor('model/derived/bbox_index.json', { format: 'monolith-studio-bbox-index-v2', geometries: { geo_d0: { objects: [], nodes: [], bounds: [[-5, -5, -5], [5, 5, 5]], extentsMm: [10, 10, 10], vertices: 8, triangles: 12 } } });
    write('donor/model/shared.glb', '');
    sources('Root:1+One:1');
    write('project/assets/block/asset.json', JSON.stringify({ format: 'monolith-scene-asset-v1', id: 'block', label: 'Block', project: 'donor', occurrences: ['occ_d0'] }));
    process.env['BUILDER_PROJECTS'] = ['project', 'donor'].map(name => path.join(h.root, name)).join(path.delimiter);
    objects({ own: { kind: 'asset', role: 'narration', asset: 'variants/library/block/asset.json', label: 'Block', registration: flat } });
    await differs('a part of another project');
    sources('Root:1+Two:1');
    await differs('where that project finds it in its CAD');
  } finally {
    if (savedCadRoot === undefined) delete process.env['JOINS_CAD_SOURCE_ROOT']; else process.env['JOINS_CAD_SOURCE_ROOT'] = savedCadRoot;
  }
});

const collar = (distance: number): Obj => ({ op: 'edit', id: 'cap_lock', set: { inputs: [{ part: { occ: ['occ_collar'] }, how: { kind: 'place', dir: '+z', distance } }] } });

test('a write names the joins that play differently, and tells the same whether the graph was read before or not', async () => {
  const far: Obj = { op: 'edit', id: 'far_mount', set: { inputs: [{ part: { occ: ['occ_far_x'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] } };
  const cases: [Obj, string[], number][] = [[collar(16), ['cap_lock'], 4], [far, ['far_mount'], 2], [{ op: 'set-text', id: 'mount', title: 'Seat the bracket' }, [], 0]];
  for (const [edit, joins, builds] of cases) {
    const write = async (warm: boolean): Promise<Obj[]> => {
      const h = harness();
      try {
        await ran(h, warm ? { op: 'report' } : { op: 'check', propose: [collar(17)], geometry: false });
        const answer = await ran(h, { ...edit, expectedRev: h.rev(), reason: 'One edit' });
        return ['changes', 'affectedStages', 'stageContinuity', 'summary'].map(field => answer[field] as Obj);
      } finally { h.close(); }
    };
    const cold = await write(false);
    assert.deepEqual(await write(true), cold);
    assert.deepEqual(cold[0], { joins, builds, totalBuilds: 4 });
  }
});

onHarness('the state before and the state after are each worked out once, and a state that comes back is still known', async h => {
  await ran(h, { op: 'report' });
  const fresh = checkCounters.fresh, write = (distance: number): Promise<Obj> => ran(h, { ...collar(distance), expectedRev: h.rev(), reason: 'One edit' });
  await write(16);
  await ran(h, { op: 'report' });
  await ran(h, { op: 'invariants' });
  assert.equal(checkCounters.fresh, fresh + 1, 'the write works out the state it makes, and every read after it finds that one');
  await write(17);
  await write(16);
  assert.equal(checkCounters.fresh, fresh + 2, 'an edit taken back is the state that was there before');
});

onHarness('changes name a step that plays its parts in another order, and the step whose page shows what is changed', async h => {
  const changed = async (req: Obj): Promise<unknown> => (await ran(h, { ...req, expectedRev: h.rev(), reason: 'One edit' }))['changes'];
  await ran(h, { op: 'set-teaching', id: 'mount', teaching: { batches: [[0], [1]] }, expectedRev: h.rev(), reason: 'One after the other' });
  assert.deepEqual(await changed({ op: 'set-teaching', id: 'mount', teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } }), { joins: ['mount'], builds: 4, totalBuilds: 4 });
  assert.deepEqual(await changed({ op: 'set-narration', id: 'cap_lock', continues: 'mount' }), { joins: ['cap_lock', 'mount'], builds: 4, totalBuilds: 4 }, 'the collar waits on the page of mount from now on');
  assert.deepEqual(await changed(collar(19)), { joins: ['cap_lock', 'mount'], builds: 4, totalBuilds: 4 }, 'and stands elsewhere on it when it comes from farther away');
});

onHarness('a unit that lies on another face is changed wherever it is worked on or shown', async h => {
  const rests: Obj = { op: 'edit', id: 'mount', set: { rests: { face: 'TOP', reason: 'the bracket goes in from below' } } }, every = ['cap_lock', 'far_mount', 'mount'];
  const checked = await ran(h, { op: 'check', propose: [rests], timeoutMs: 20000, arrivalTimeoutMs: 20000 });
  // The unit stands on its head now, so the page of the far insert no longer shows it beside its own work.
  assert.deepEqual([...new Set((checked['results'] as Obj[]).map(r => r['join']))].sort(), every);
  assert.deepEqual((await ran(h, { ...rests, expectedRev: h.rev(), reason: 'One edit' }))['changes'], { joins: every, builds: 4, totalBuilds: 4 });
});

onHarness('a proposal checked in one build measures what it changes there, also when it touches no join itself', async h => {
  const teach: Obj = { op: 'set-teaching', id: 'mount', teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } };
  for (const config of ['all', 'A X']) {
    const checked = await ran(h, { op: 'check', propose: [teach], config, timeoutMs: 20000, arrivalTimeoutMs: 20000 });
    assert.deepEqual([...new Set((checked['results'] as Obj[]).map(r => r['join']))], ['mount'], config);
  }
});

onHarness('an edit of words proves nothing again in the background', async h => {
  enableBackgroundProof(true);
  try {
    await retitle(h, 'Seat the bracket');
    assert.deepEqual([proofQueue(h.dataset).running, proofQueue(h.dataset).pending], [false, []]);
    await ran(h, { ...collar(18), expectedRev: h.rev(), reason: 'One edit' });
    assert.deepEqual(proofQueue(h.dataset).pending, ['cap_lock']);
    await proofIdle(h.dataset);
  } finally { enableBackgroundProof(false); }
});

onHarness('a scope that is no scope is refused, not read as something else', async h => {
  for (const req of [{ op: 'check', propose: [collar(18)], scope: 'ful' }, { op: 'gate', scope: 'auto' }]) {
    const answer = await h.run(req);
    assert.deepEqual([answer.ok, (answer['problems'] as { code: string }[])[0]?.code], [false, 'BAD_SHAPE']);
  }
});

onHarness('a summary of one step tells what the summary of the whole guide tells of it', async h => {
  type Row = Obj & { join: string }; type Family = Obj & { joins: Row[] };
  const familiesOf = (answer: Obj): Family[] => ((answer['proof'] as Obj)['families'] as Family[] | undefined) ?? [];
  const whole = familiesOf(await ran(h, { op: 'geometry-status' }));
  assert.ok(whole.length > 0);
  for (const id of ['mount', 'cap_lock', 'far_mount']) {
    const one = familiesOf(await ran(h, { op: 'brief', join: id }));
    assert.deepEqual(one.flatMap(f => f.joins), whole.flatMap(f => f.joins.filter(row => row.join === id)), id);
  }
});

onHarness('check of a proposal measures the joins it changes, every join only when scope full is asked for, and none for words alone', async h => {
  const measured = async (req: Obj): Promise<string[]> => [...new Set(((await ran(h, { op: 'check', timeoutMs: 20000, arrivalTimeoutMs: 20000, ...req }))['results'] as Obj[] | undefined ?? []).map(r => String(r['join'])))].sort();
  const title = [{ op: 'set-text', id: 'mount', title: 'Proposed title' }], every = ['cap_lock', 'far_mount', 'mount'];
  for (const config of [{}, { config: 'all' }]) {
    assert.deepEqual(await measured({ propose: title, ...config }), []);
    assert.deepEqual(await measured({ propose: title, scope: 'full', ...config }), every);
  }
  assert.deepEqual(await measured({ propose: [{ op: 'edit', id: 'mount', set: { chapter: 'Elsewhere' } }] }), ['mount'], 'a fallback to full keeps the touched joins');
});

onHarness('a past compile receipt of the older form, which may have looked at part of the guide, never answers a read of that revision', async h => {
  const pastRev = h.rev(), history = storePaths(h.dataset).history;
  await retitle(h, 'Seat the bracket');
  appendReportReceipt(history, 'compile', pastRev, null, { format: 'monolith-join-compile-summary-v1', graphRev: pastRev, verdict: 'pass', steps: 1 });
  const past = await ran(h, { op: 'compile', rev: pastRev, write: false, arrivals: false });
  assert.deepEqual([past['kept'], past['regenerated']], [undefined, true]);
});

test('the background proof queue merges joins and families of every queued request and keeps unrelated unchecked rows', async () => {
  const dataset = 'proof-coalesce';
  enableBackgroundProof(true);
  try {
    const hold = (): { release: () => void; done: Promise<void> } => { let release = (): void => {}; const gate = new Promise<void>(r => { release = r; }); return { release: () => release(), done: runProof(dataset, [], () => gate) }; };
    let blocker = hold();
    const calls: { joins: string[] | null; families: string[] | null; which: string }[] = [];
    const work = (which: string, unchecked: [string, string][]) => async (scope: { joins: string[] | null; families: string[] | null }) => { calls.push({ ...scope, which }); return { rev: 1, unchecked: new Map(unchecked) }; };
    scheduleProof(dataset, ['a'], work('full', [['F1|x', 'kept'], ['F2|a', 'stale']]));
    blocker.release(); await blocker.done; await proofIdle(dataset);
    blocker = hold();
    scheduleProof(dataset, ['a'], work('first', []), { joins: ['a'], families: ['F2'] });
    scheduleProof(dataset, ['b'], work('second', []), { joins: ['b'], families: ['F3'] });
    assert.deepEqual(proofQueue(dataset).pending.sort(), ['a', 'b']);
    blocker.release(); await blocker.done; await proofIdle(dataset);
    assert.deepEqual(calls.map(c => c.which), ['full', 'second'], 'one run, with the later callback');
    assert.deepEqual([calls[1]?.joins?.sort(), calls[1]?.families?.sort()], [['a', 'b'], ['F2', 'F3']]);
    assert.deepEqual([...proofQueue(dataset).unchecked.keys()], ['F1|x'], 'a partial run replaces only the rows it measured');
    blocker = hold();
    scheduleProof(dataset, ['a'], work('scoped', []), { joins: ['a'], families: ['F2'] });
    scheduleProof(dataset, ['c'], work('whole', []));
    blocker.release(); await blocker.done; await proofIdle(dataset);
    assert.deepEqual([calls.at(-1)?.which, calls.at(-1)?.joins, calls.at(-1)?.families], ['whole', null, null], 'a full request dominates a scoped one');
  } finally {
    enableBackgroundProof(false);
  }
});
