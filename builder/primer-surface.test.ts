// Boot reads primer.json before the decision matrix is loaded, so the loader asks for the matrix
// itself: a "when" code the matrix lacks must keep the page away even on that first load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BuildMatrix } from '../core/build-lanes.ts';

const { loadProjectPrimer } = await import('./reader-surfaces.ts');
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

test('a project with the page switched off never asks for its file', async () => {
  let asked = 0;
  setBuilderDocs('PRIMER', null);
  await loadProjectPrimer(false, 'variants/projects/demo', () => Promise.resolve(null), () => { asked++; return served(primer(['4']))(''); });
  assert.equal(asked, 0);
  assert.equal(loaded(), null);
});
