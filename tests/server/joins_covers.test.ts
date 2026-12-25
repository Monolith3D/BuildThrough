// Which page of a chapter its stage tile shows.
//
// Run from the repository root (after the browser build): node tests/server/joins_covers.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeChapters } from '../../server/joins/model.ts';
import { rowLooks, type ViewPreferences, type ViewRow } from '../../server/joins/views.ts';

const row = (id: string, join: string, more: Partial<ViewRow> = {}): ViewRow => ({ id, stage: 'bench', label: 'Prepare', join: { id: join, chapter: 'Prepare' }, follower: false, ...more });
const looked = (rows: ViewRow[], preferences: ViewPreferences) => { const { looks, problems } = rowLooks(rows, 'HOME', preferences); return { tiles: rows.filter((_, i) => looks[i]?.tile).map(({ id }) => id), looks, problems: problems.map(p => [p.code, p.sample]) }; };

test('a stage shows its optional lesson where it plays, and the finished copies elsewhere', () => {
  const problems: { code: string; message: string }[] = [];
  const chapters = normalizeChapters({ Prepare: { cover: ['optional', { join: 'repeat', scene: 'copies' }] } }, problems);
  assert.deepEqual(problems, []);
  const rows = [row('optional', 'optional'), row('taught', 'repeat'), row('copies', 'repeat', { follower: true, copies: true })];
  const admission = [{ key: 'optional', samples: ['on'] }, { key: 'taught', samples: ['on', 'off'] }, { key: 'copies', samples: ['on', 'off'] }];
  const both = looked(rows, { chapters, admission });
  assert.deepEqual([both.tiles, both.problems], [['optional', 'copies'], []]);
  const missing = looked(rows, { chapters, admission: admission.map(own => own.key === 'copies' ? { ...own, samples: ['on'] } : own) });
  assert.deepEqual(missing.problems, [['COVER_NOT_ADMITTED', 'off']]);
  // A guide that plays no step of one candidate takes the candidates it plays.
  const without = looked(rows.slice(1), { chapters, admission: admission.slice(1) });
  assert.deepEqual([without.tiles, without.problems], [['copies'], []]);
});

test('each configuration gets the last admitted scene of a chapter cover join', () => {
  const rows = ['first', 'finish', 'alternate'].map(id => row(id, 'assemble', { camera: { cover: { view: 'FRONT' } } }));
  const admission = [{ key: 'first', samples: ['a'] }, { key: 'finish', samples: ['a'] }, { key: 'alternate', samples: ['b'] }];
  for (const chapters of [{ Prepare: { cover: 'assemble' } }, undefined]) {
    const { tiles, looks, problems } = looked(rows, { chapters, admission });
    assert.deepEqual([tiles, problems], [['finish', 'alternate'], []]);
    assert.ok(looks.slice(1).every(look => look.cover));
  }
});

test('a shared scene cannot replace a later finish in a configuration that plays both', () => {
  const rows = ['shared', 'finish'].map(id => row(id, 'assemble')), chapters = { Prepare: { cover: 'assemble' } };
  const { tiles, looks, problems } = looked(rows, { chapters, admission: [{ key: 'shared', samples: ['a', 'b'] }, { key: 'finish', samples: ['b'] }] });
  assert.deepEqual([tiles, problems], [['shared', 'finish'], []]);
  assert.deepEqual(looks.map(({ tile }) => tile), ['else', true], 'the build that plays both takes the later one');
  const unscoped = looked(rows, { chapters });
  assert.deepEqual([unscoped.tiles, unscoped.problems], [['finish'], []]);
});
