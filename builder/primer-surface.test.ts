// Boot reads primer.json before the decision matrix is loaded, so the loader asks for the matrix
// itself: a "when" code the matrix lacks must keep the page away even on that first load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BuildMatrix } from '../core/build-lanes.ts';

const { loadProjectIntroduction, loadProjectPrimer, renderPrimer } = await import('./reader-surfaces.ts');
const { BUILDER_DOCS_STATE, setBuilderDocs } = await import('../core/state-builder-docs.ts');
const { MATRIX_STATE, setMatrix } = await import('../core/state-matrix.ts');

const matrix = { axes: [{ id: 'drive', values: [{ code: '2' }, { code: '4' }] }] };
const primer = (codes: string[]) => ({
  version: 1, title: 'Before you build', lead: 'Read first.',
  sections: [{ id: 'choose', title: 'Choose', items: [{ id: 'frame', tag: 'Check', title: 'Frame', short: 'x', when: { drive: codes } }] }],
});
const served = (body: unknown): typeof fetch => () => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

const loaded = (): { title: string } | null => BUILDER_DOCS_STATE.PRIMER;

async function boot(codes: string[], available = true): Promise<number> {
  setMatrix('MAT', null);
  setBuilderDocs('PRIMER', null);
  let loads = 0;
  const ensureMatrix = async () => {
    if (!MATRIX_STATE.MAT) { loads++; await Promise.resolve(); setMatrix('MAT', matrix as never); }
    return MATRIX_STATE.MAT as BuildMatrix | null;
  };
  const warn = console.warn;
  console.warn = () => {};
  try { await loadProjectPrimer(available, 'variants/projects/demo', ensureMatrix, served(primer(codes))); }
  finally { console.warn = warn; }
  return loads;
}

test('a primer is checked against a matrix that loads only after boot asks for it', async () => {
  assert.equal(await boot(['6']), 1, 'the matrix is loaded for the check');
  assert.equal(loaded(), null, 'a "when" code the matrix lacks keeps the page away');
  await boot(['4']);
  assert.equal(loaded()?.title, 'Before you build', 'a valid primer loads');
});

test('two short rows with one label say which build each is for until a build is chosen, then only its own row stands', () => {
  const page = { version: 1 as const, title: 'T', lead: 'L', sections: [], glance: [{ label: 'Fits', value: 'All' }, { label: 'Screws', value: '10 mm', scope: 'Two-motor', when: { drive: ['2'] } }, { label: 'Screws', value: '12 mm', scope: 'Four-motor', when: { drive: ['4'] } }] };
  const rows = (config: Record<string, string> | null) => {
    const els: Record<string, { innerHTML: string; hidden?: boolean }> = {};
    renderPrimer({ getElementById: (id: string) => els[id] ??= { innerHTML: '' } } as unknown as Document, page, { config, linkShown: () => true }, new Set());
    return (els['primerGlance']?.innerHTML ?? '').split('</div><div class="pkgrow">').map(row => row.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|'));
  };
  assert.deepEqual(rows(null), ['|Fits|All|', '|Screws|Two-motor|10 mm|', '|Screws|Four-motor|12 mm|']);
  assert.deepEqual(rows({ drive: '4' }), ['|Fits|All|', 'Screws|12 mm|']);
});

test('a project with the page switched off never asks for its file, nor does a build of several projects', async () => {
  const both = { ...matrix, combination: { members: ['demo', 'other'].map(id => ({ id, label: id, matrix })), field: (name: string) => name } };
  for (const [available, MAT] of [[false, null], [true, both]] as const) {
    let asked = 0;
    setMatrix('MAT', MAT as never);
    setBuilderDocs('PRIMER', null);
    setBuilderDocs('INTRO', null);
    const ask: typeof fetch = () => { asked++; return served(primer(['4']))(''); }, before = globalThis.fetch;
    globalThis.fetch = ask;
    try { await Promise.all([loadProjectPrimer(available, 'variants/projects/demo', () => Promise.resolve(matrix as never), ask), loadProjectIntroduction(available, 'variants/projects/demo')]); }
    finally { globalThis.fetch = before; }
    assert.deepEqual([asked, loaded(), BUILDER_DOCS_STATE.INTRO], [0, null, null], 'what one project says about itself alone is not said of a build with others');
  }
  setMatrix('MAT', null);
});
