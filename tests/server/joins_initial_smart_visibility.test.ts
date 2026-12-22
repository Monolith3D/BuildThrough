import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Project, Occurrence, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { resolvedFocusSet } from '../../core/view-link.js';
import { timelineStepMovingTargets, hydrateTimelineRuntime, timelineRecord } from '../../core/stage-timeline.js';
import type { TimelineSequence } from '../../core/stage-timeline.js';
function fixture(visible: boolean, membership: 'on' | 'off' = 'on') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-initial-smart-'));
    fs.mkdirSync(path.join(root, 'core'));
    fs.writeFileSync(path.join(root, 'core/datasets.registry.json'), JSON.stringify({ datasets: { initial: { manifest: 'manifest.json', smartObjects: 'smart.json' } } }));
    fs.writeFileSync(path.join(root, 'smart.json'), JSON.stringify({ descriptors: { 'test/belt': { kind: 'belt', buildCells: { mode: { [membership]: 'need' } }, states: { staged: {}, routed: {} } } } }));
    const occ = new Map<string, Occurrence>(['frame', 'body'].map((id, i) => [id, { key: 'occ|' + id, occId: id, geomId: id, name: id, path: [id], scope: [], world: [[1, 0, 0, i * 30], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], box: { min: [i * 30 - 1, -1, -1], max: [i * 30 + 1, 1, 1] }, local: { min: [-1, -1, -1], max: [1, 1, 1] }, center: [i * 30, 0, 0], fastener: null, deflection: null }]));
    const samples: Sample[] = ['on', 'off'].map(mode => ({ key: mode, params: { mode }, family: mode, label: mode, code: mode, evaluation: mode, occIds: new Set(occ.keys()), seatsHash: mode, stored: true, seat: id => occ.get(id) }));
    const project = { dataset: 'initial', projectId: 'initial', root, occ, samples, checkSamples: new Map(samples.map(s => [s.key, s])), references: new Map(), space: { axes: [{ id: 'mode', values: ['on', 'off'] }], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
    const graph = emptyGraph('initial'), problems: Problem[] = [];
    graph.joins = [{ id: 'belt', verb: 'smart', descriptor: 'test/belt', initial: 'staged', chapter: 'Install', ...(visible ? { initialVisible: true } : {}) }, { id: 'fit', chapter: 'Install', base: { result: 'rest' }, inputs: [{ part: { occ: ['body'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] }, { id: 'route', verb: 'state', base: { result: 'fit' }, sets: { belt: 'routed' }, chapter: 'Install' }].map(j => { const out = normalizeJoin(j, problems); assert.ok(out); return out; });
    graph.presentation = { steps: { fit: { title: 'Install the body' }, route: { title: 'Route the belt' } } };
    return { root, project, graph, problems };
}
test('explicit initial visibility is accepted on a smart declaration with its chapter', () => { const f = fixture(true); try {
    assert.deepEqual(f.problems, []);
}
finally {
    fs.rmSync(f.root, { recursive: true, force: true });
} });
test('initial presence adds neither a state transition nor a playback mover or reader step', () => { const f = fixture(false); try {
    const declaration = f.graph.joins[0];
    assert.ok(declaration);
    Object.assign(declaration, { initialVisible: true });
    const model = buildModel(f.project, f.graph);
    assert.deepEqual(model.problems.filter(p => !p.warning), []);
    const c = compileGraph(model);
    assert.deepEqual(c.errors, []);
    const seq = (c.doc as unknown as {
        seq: TimelineSequence;
    }).seq;
    hydrateTimelineRuntime(seq);
    const stage = Object.values(seq.stageTimelines ?? {})[0];
    assert.ok(stage);
    assert.ok(stage.initial.visible.includes('belt|belt'));
    assert.deepEqual(seq.steps.map(s => s.key), ['js_fit', 'js_route']);
    assert.ok(!timelineStepMovingTargets(seq, 0).includes('belt|belt'));
    assert.deepEqual(stage.smartObjects?.find(r => r.id === 'belt')?.stepStates, { js_route: 'routed' });
    assert.equal(model.samples.find(s => s.sample.key === 'off')?.nodes.get('belt')?.exists, false);
}
finally {
    fs.rmSync(f.root, { recursive: true, force: true });
} });
test('unmarked declarations still appear when their work starts', () => { const f = fixture(false); try {
    const c = compileGraph(buildModel(f.project, f.graph)), seq = (c.doc as unknown as {
        seq: TimelineSequence;
    }).seq, stage = Object.values(seq.stageTimelines ?? {})[0];
    assert.ok(stage);
    assert.ok(!stage.initial.visible.includes('belt|belt'));
}
finally {
    fs.rmSync(f.root, { recursive: true, force: true });
} });
test('initial visibility refuses non-smart declarations, false and a missing chapter', () => { for (const raw of [{ id: 'bad', verb: 'inspect', parts: [{ occ: ['body'] }], initialVisible: true, chapter: 'Work' }, { id: 'bad', verb: 'smart', descriptor: 'test/belt', initial: 'staged', initialVisible: false, chapter: 'Work' }, { id: 'bad', verb: 'smart', descriptor: 'test/belt', initial: 'staged', initialVisible: true }]) {
    const problems: Problem[] = [];
    normalizeJoin(raw, problems);
    assert.ok(problems.length);
} });
test('initial presence begins in its declared chapter and creates no earlier motion', () => { const f = fixture(true); try {
    f.graph.joins.unshift({ id: 'check', verb: 'inspect', parts: [{ occ: ['frame'] }], chapter: 'Before' });
    (f.graph.presentation.steps ??= {}).check = { title: 'Check the frame' };
    f.graph.presentation.chapterOrder = ['Before', 'Install'];
    const c = compileGraph(buildModel(f.project, f.graph));
    assert.deepEqual(c.errors, []);
    const seq = (c.doc as unknown as {
        seq: TimelineSequence;
    }).seq;
    const stages = Object.values(seq.stageTimelines ?? {});
    assert.equal(stages.length, 2);
    assert.ok(!stages[0]?.initial.visible.includes('belt|belt'));
    assert.ok(stages[1]?.initial.visible.includes('belt|belt'));
}
finally {
    fs.rmSync(f.root, { recursive: true, force: true });
} });
test('a declaration does not create a chapter when there is no work in that chapter', () => { const f = fixture(true); try {
    const declaration = f.graph.joins[0];
    assert.ok(declaration);
    declaration.chapter = 'No work';
    const c = compileGraph(buildModel(f.project, f.graph));
    assert.deepEqual(c.errors, []);
    const seq = (c.doc as unknown as {
        seq: TimelineSequence;
    }).seq;
    assert.equal(Object.values(seq.stageTimelines ?? {}).length, 1);
    assert.ok(!Object.values(seq.stageTimelines ?? {})[0]?.initial.visible.includes('belt|belt'));
}
finally {
    fs.rmSync(f.root, { recursive: true, force: true });
} });

test('initial presence survives a first raw row absent from the object build', () => {
 const f=fixture(true,'off');try{
 // The first raw row installs a part only the other build has.
 const frame=f.project.occ.get('frame');assert.ok(frame);
 f.project.occ.set('extra',{...frame,key:'occ|extra',occId:'extra',geomId:'extra',name:'extra',path:['extra'],world:[[1,0,0,60],[0,1,0,0],[0,0,1,0],[0,0,0,1]],box:{min:[59,-1,-1],max:[61,1,1]},center:[60,0,0]});
 for(const sample of f.project.samples){if(sample.key==='on'){sample.occIds.add('extra');sample.seat=id=>f.project.occ.get(id);}else sample.seat=id=>id==='extra'?undefined:f.project.occ.get(id);}
 const check=normalizeJoin({id:'check',chapter:'Install',base:{result:'rest'},inputs:[{part:{occ:['extra']},how:{kind:'place',dir:'+z',distance:10}}]},[]);assert.ok(check);f.graph.joins.unshift(check);
 const fit=f.graph.joins.find(j=>j.id==='fit');assert.ok(fit);fit.base={result:'check'};
 (f.graph.presentation.steps??={}).check={title:'Fit the optional part'};
 const model=buildModel(f.project,f.graph);assert.deepEqual(model.problems.filter(p=>!p.warning),[]);assert.equal(model.samples.find(s=>s.sample.key==='off')?.states.get('js_check')?.active,false);
 const c=compileGraph(model);assert.deepEqual(c.errors,[]);const seq=(c.doc as unknown as {seq:TimelineSequence}).seq;hydrateTimelineRuntime(seq);const stage=Object.values(seq.stageTimelines??{})[0];assert.ok(stage);
 const index=seq.steps.findIndex(s=>s.key==='js_fit'),entry=timelineRecord(seq,index);assert.ok(entry);assert.ok(entry.start.visible.includes('belt|belt'));assert.ok(!timelineStepMovingTargets(seq,index).includes('belt|belt'));
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('shared state cameras follow only the declared visible replacement in that build', () => {
    for (const mode of ['both', 'on', 'off', 'unrelated', 'absent', 'overlap']) {
        const f = fixture(false);
        try {
            const file = path.join(f.root, 'smart.json');
            const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { descriptors: Record<string, Record<string, unknown>> };
            doc.descriptors['test/alternate'] = {
                ...doc.descriptors['test/belt'], buildCells: { mode: mode === 'overlap' ? { on: 'need', off: 'need' } : { off: 'need' } },
                focusTwinOf: mode === 'unrelated' ? 'test/other' : 'test/belt',
            };
            fs.writeFileSync(file, JSON.stringify(doc));
            f.graph.joins.unshift({ id: 'alternate', verb: 'smart', descriptor: 'test/alternate', initial: 'staged', chapter: 'Install' });
            const route = f.graph.joins.find(j => j.id === 'route');
            assert.ok(route?.sets);
            route.sets['alternate'] = 'routed';
            const camera = { focus: [{ result: 'belt' }], reason: 'Follow the active belt' };
            const id = mode === 'absent' ? 'fit' : 'route';
            Object.assign((f.graph.presentation.steps ??= {})[id] ??= {}, { camera });
            const next = normalizeJoin({ id: 'check', chapter: 'Install', verb: 'state', base: { result: 'route' }, sets: { belt: 'staged', alternate: 'staged' } }, []);
            assert.ok(next);
            f.graph.joins.push(next);
            f.graph.presentation.steps.check = { title: 'Check the belt' };
            const selected = f.project.samples.filter(s => !['on', 'off'].includes(mode) || s.key === mode);
            const c = compileGraph(buildModel(f.project, f.graph, selected));
            const seq = (c.doc as unknown as { seq: TimelineSequence }).seq;
            const stage = Object.values(seq.stageTimelines ?? {})[0];
            assert.ok(stage);
            if (mode === 'absent' || mode === 'unrelated' || mode === 'overlap') {
                assert.ok(c.errors.some(p => p.code === 'FOCUS_HIDDEN' && p.sample === 'off'), mode);
                continue;
            }
            assert.deepEqual(c.errors, [], mode + ': ' + JSON.stringify(c.errors));
            assert.deepEqual(seq.steps.find(s => s.key === 'js_route')?.focus, ['belt|belt']);
            assert.ok(seq.steps.some(s => s.key === 'js_check' && s.focus === undefined));
            assert.deepEqual(c.warnings.filter(p => p.code === 'FOCUS_HIDDEN' && p.join === 'check'), []);
            const index = seq.steps.findIndex(s => s.key === 'js_route');
            const targets = resolvedFocusSet(seq, index, 0, false, doc);
            const visible = stage.smartObjects?.filter(s => targets.has(s.kind + '|' + s.id) && Object.hasOwn(s.stepStates, 'js_route'));
            assert.deepEqual(visible?.map(s => s.id).sort(), mode === 'on' ? ['belt'] : mode === 'off' ? ['alternate'] : ['alternate', 'belt']);
            if (mode === 'on') assert.deepEqual(stage.smartObjects?.map(s => s.id), ['belt']);
        } finally {
            fs.rmSync(f.root, { recursive: true, force: true });
        }
    }
});
