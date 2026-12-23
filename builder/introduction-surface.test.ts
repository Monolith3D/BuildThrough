// The introduction of a project: where it sits in the journey, which choices its pages offer, and what it shows and leaves
// behind. The decision matrix alone says what goes together, the page only asks it. Run from the repo root:
//   node builder/introduction-surface.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PHASE_SURFACES } from '../core/phase-surface-policy.js';
import { at } from '../core/checked.js';

// ── where the page sits in the journey ──────────────────────────────────────────────────────
test('where the page sits in the journey', () => {
  const intro=PHASE_SURFACES.findIndex(surface=>surface.id==='builder.introduction'), guide=PHASE_SURFACES.findIndex(surface=>surface.id==='builder.guide');
  assert.ok(intro>=0&&guide>=0&&intro<guide, 'Introduction is a Plan surface listed before Guided setup');
  assert.equal(at(PHASE_SURFACES,intro).phase,'Plan');
  assert.equal(at(PHASE_SURFACES,intro).capability,'introduction');
  assert.equal(at(PHASE_SURFACES,intro).projectScoped,true);
});

// ── phase-surface availability honours the capability ───────────────────────────────────────
globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;
const store:Record<string,string>={};
globalThis.localStorage=({getItem:(k:string)=>store[k]??null,setItem:(k:string,v:unknown)=>{store[k]=String(v);},removeItem:(k:string)=>{delete store[k];}}) as unknown as Storage;
const { setAuthored }=await import('../core/state-authored.js');
const { partial }=await import('../core/state-doubles.support.ts');
const { phaseSurfaceAvailability, projectSurfacePhase, phaseSurfaceDefaultEnabled }=await import('../core/phase-surfaces.js');

test('phase-surface availability honours the capability', () => {
  setAuthored('AUTHORED', partial<import('../core/state-authored.js').AuthoredDocument>({}));
  assert.deepEqual([...phaseSurfaceAvailability({introduction:true, guide:true, configure:true})], ['builder.introduction','builder.guide','builder.configure']);
  assert.deepEqual([...phaseSurfaceAvailability({introduction:false, guide:true})], ['builder.guide']);
  assert.equal(projectSurfacePhase('builder.introduction'), 'Plan');
  assert.equal(phaseSurfaceDefaultEnabled('builder.introduction','example'), true);
  assert.equal(phaseSurfaceDefaultEnabled('builder.introduction',''), false);
});

// ── the page itself ─────────────────────────────────────────────────────────────────────────
globalThis.window=new EventTarget() as unknown as Window & typeof globalThis;
const { installFakeDom }=await import('../core/config-ui-dom.support.ts');
type FakeDomElement=import('../core/config-ui-dom.support.ts').FakeDomElement;
type IntroductionDocument=import('../core/introduction.js').IntroductionDocument;
type Side=import('../core/build-scene.support.ts').Side;
type Row=NonNullable<Side['matrix']['rows']>[number];
const THREE=await import('three');
const { must }=await import('../core/checked.js');
const { mkFusedSeg }=await import('../core/config-ui.js');
const { choiceOf }=await import('../core/introduction.js');
const { ST }=await import('../core/state.js');
const { MATRIX_STATE }=await import('../core/state-matrix.js');
const { MODEL_STATE }=await import('../core/state-model.js');
const { openBuild, parts, tree }=await import('../core/build-scene.support.ts');
const { createIntroductionSurface }=await import('./introduction-surface.js');
const dom=installFakeDom();
Object.assign(globalThis.document,{documentElement:{dataset:{}}});

const el=(classes: string, parent?: FakeDomElement): FakeDomElement => { const made=globalThis.document.createElement('div') as unknown as FakeDomElement; made.className=classes; parent?.appendChild(made); return made; };
const rule=(axis: string, code: string, cells: Record<string, Record<string, string>>, when?: Record<string, string[]>): Row => ({ id: axis+code, name: axis+code, section: 'OPT', kind: 'option', optAxis: axis, optCode: code, cells, ...(when ? { when } : {}) });
const machine=(axes: Record<string, string[]>, rules: Row[], more: Partial<Side['matrix']>={}): Side => { const own=tree(axes, ['frame']); return { matrix: { ...own, ...more, rows: [...own.rows ?? [], ...rules] }, boxes: { frame: [[0, 0, 0], [100, 100, 100]] } }; };
const pages=(...asked: string[][]): Pick<IntroductionDocument, 'version' | 'groups' | 'pages'> => ({ version: 4, groups: { all: ['All'] }, pages: [{ title: 'Start', body: 'b' }, ...asked.map((selectors, i) => ({ title: `Page ${String(i+1)}`, body: 'b', ...(i ? {} : { reveal: 'all' }), selectors }))] });

/** Opens the introduction of the machine as a visitor does, with a page of buttons in place of the real one. */
function introduce(sides: Record<string, Side>, doc: IntroductionDocument, start?: { page?: number; code?: string }) {
  openBuild('machine', { sides, pairs: sides.tool ? [{ projects: ['machine', 'tool'], rows: [] }] : [] });
  Object.assign(ST, { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: { clientWidth: 1600, clientHeight: 900, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1600, height: 900, right: 1600, bottom: 900 }) } });
  ST.scene.add(ST.pivot);
  const panel=el('panel'), nav=el('nav', panel), dots=doc.pages.map((_, i) => { const dot=el('dot', nav); dot.setAttribute('data-page', i); return dot; });
  for (const id of doc.pages.flatMap(page => page.selectors ?? [])) {
    const row=el('intro-paths', panel), values=(choiceOf(doc, id) ?? MATRIX_STATE.MAT?.axes.find(axis => axis.id === id))?.values ?? [];
    row.dataset.axis=id;
    row.appendChild(mkFusedSeg(id, values.map(({ code, label }) => ({ value: code, label: String(label) })), undefined, () => undefined, row as never, {}) as unknown as FakeDomElement);
  }
  const surface=createIntroductionSurface({ panel: () => panel as never, column: () => null, pages: () => [], nav: () => nav as never, cta: () => null, choiceButtons: () => panel.querySelectorAll('.stab') as never });
  assert.deepEqual(surface.enter(doc, start), { errors: [] });
  return {
    surface, open: () => dots.flatMap((dot, i) => (dot as unknown as { hidden?: boolean }).hidden ? [] : [i]),
    pick: (axis: string, value: string) => { panel.dispatch('intro-pick', { detail: { axis, value } }); return surface.configuration(); },
    offered: (id: string) => { dom.flushFrames(); return panel.querySelectorAll('.stab').filter(button => button.closest('.intro-paths')?.dataset.axis === id && !button.classList.contains('bcollapsed') && !button.disabled).map(button => button.textContent); },
  };
}

test('a choice is offered when the decision matrix keeps all of its fields together', () => {
  const doc: IntroductionDocument={ ...pages(['pack']), choices: [{ id: 'pack', label: 'Pack', fields: ['a', 'b'], values: [{ code: '1', label: 'Small', parts: ['1', '1'] }, { code: '2', label: 'Large', parts: ['2', '2'] }, { code: '21', label: 'Mixed', parts: ['2', '1'] }] }] };
  const page=introduce({ machine: machine({ a: ['1', '2'], b: ['1', '2'] }, [rule('a', '1', { b: { 2: 'out' } }), rule('a', '2', { b: { 1: 'out' } })]) }, doc);
  assert.deepEqual([page.offered('pack'), page.pick('pack', '21'), page.pick('pack', '2')], [['Small', 'Large'], { a: '1', b: '1' }, { a: '2', b: '2' }]);
});

test('the decision matrix settles the other choices, and what is chosen is what is shown', () => {
  const page=introduce({ machine: machine({ a: ['1', '2'], b: ['1', '2'], c: ['1', '2'] }, [rule('c', '2', { b: { 1: 'out' } }), rule('b', '2', { a: { 1: 'out' } })]) }, pages(['a'], ['b'], ['c']));
  assert.deepEqual(page.pick('c', '2'), { a: '2', b: '2', c: '2' });
  assert.deepEqual(MODEL_STATE.BUILD?.config, page.surface.configuration());
  page.pick('a', '2');
  assert.deepEqual(page.pick('c', '1'), { a: '2', b: '1', c: '1' }, 'what had to give way comes back, as in Configure');
});

test('an option a condition rules out is offered again when the condition is gone', () => {
  for (const side of [machine({ a: ['1', '2'], b: ['1', '2'] }, [rule('b', '2', { b: { 2: 'out' } }, { a: ['1'] })]), machine({ a: ['1', '2'], b: ['1', '2'] }, [], { constraints: [{ when: { a: ['1'] }, cells: { b: { 2: 'out' } }, reason: 'Not with 1' }] })]) {
    const page=introduce({ machine: side }, pages(['a'], ['b']));
    assert.deepEqual([page.offered('b'), page.open(), page.pick('b', '2')], [['1'], [0, 1], { a: '1', b: '1' }]);
    page.pick('a', '2');
    assert.deepEqual([page.offered('b'), page.open(), page.pick('b', '2')], [['1', '2'], [0, 1, 2], { a: '2', b: '2' }]);
  }
});

test('a link opens on a page that has something to ask, and keeps what no page asks', () => {
  const side=machine({ a: ['1', '2'], b: ['1', '2'], c: ['1', '2'] }, [rule('a', '2', { b: { 1: 'out', 2: 'out' } })]), doc=pages(['a'], ['b']);
  for (const [code, asked, page] of [['1-1-2', 2, 2], ['2-1-2', 2, 1]] as const) {
    const { surface }=introduce({ machine: side }, doc, { code, page: asked });
    assert.deepEqual([surface.page(), surface.configuration().c, surface.state().code], [page, '2', code]);
  }
});

test('beside another project the page shows its own project only and keeps the choices of both', () => {
  const tool: Side={ matrix: tree({ x: ['P', 'Q'] }, ['bit']), boxes: { bit: [[200, 0, 0], [210, 10, 10]] } };
  const { surface, pick }=introduce({ machine: machine({ a: ['1', '2'] }, []), tool }, pages(['a']), { code: '2+Q' });
  const seen=() => parts().map(mesh => mesh.userData.partKey);
  assert.deepEqual([surface.configuration(), surface.state().code, seen()], [{ a: '2', x: 'Q' }, '2+Q', []]);
  surface.goTo(1);
  assert.deepEqual([pick('a', '1'), seen()], [{ a: '1', x: 'Q' }, ['occ|frame']]);
  surface.exit();
  assert.deepEqual(seen().sort(), ['occ|bit', 'occ|frame'], 'and leaves both in view, also when the project has no guide pages');
});

test('a choice of the document keeps its own words', () => {
  const doc: IntroductionDocument={ ...pages(['a']), choices: [{ id: 'a', label: 'A', fields: ['a'], values: [{ code: '1', label: 'The light one', parts: ['1'] }, { code: '2', label: 'The strong one', parts: ['2'] }] }] };
  assert.deepEqual(introduce({ machine: machine({ a: ['1', '2'] }, []) }, doc).offered('a').map(String), ['The light one', 'The strong one']);
  assert.equal(must(doc.choices?.[0], 'the choice').label, 'A');
});
