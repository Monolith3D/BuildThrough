// The geometry reads (server/joins/reads.ts) refuse a request they cannot answer, with a reason, before any geometry
// is read: on the enclosure fixture, with a small guide written into a scratch store.
//
// Run from the repository root (after the browser build): node tests/server/joins_reads.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-reads-'));
delete process.env['SOLIDCRAFT_CLI'];
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_DEFLECTION_FILE'] = path.join(root, 'part_deflection.json');

const { handle } = await import('../../server/joins/api.ts');
const { closeReads } = await import('../../server/joins/reads.ts');
const { loadProject } = await import('../../server/joins/project.ts');

type Json = Record<string, any>;
const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer?.error ?? answer)).slice(0, 800);
const codes = (answer: Json): string[] => (answer['problems'] ?? []).map((p: Json) => p.code);

// FL 250: the left door's C hinge screws, one of them, and the vertical straight they clamp.
const FL = 'FL 250x250x250';
const parts = [...(await loadProject('enclosure')).occ.values()].filter(o => o.path[1] === 'FL_250:1');
const occOf = (name: string, ...where: string[]): string => parts.find(o => o.name === name && where.every(w => o.path.includes(w)))?.occId as string;
const SCREW = occOf('M3X16 SHCS', 'FL_250_Left_Flap:1', 'Knuckle_Unit_Flap_C:1', 'M3X16 SHCS:1');
const STRAIGHT = occOf('FL_250mm_upright_x6', 'FL_250_Left_Flap:1');
assert.ok(SCREW && STRAIGHT);
// The guide: the rear corners prepared on the bench, and the left door's C hinge screwed to its straight.
fs.mkdirSync(path.join(root, 'store', 'enclosure'), { recursive: true });
fs.writeFileSync(path.join(root, 'store', 'enclosure', 'graph.json'), JSON.stringify({ format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 1, presentation: {}, positions: {}, joins: [
  { id: 'prep_corner', verb: 'join', chapter: 'Prepare', base: { part: { name: '[a]_gusset_x12', in: ['*Back_Gusset_Unit*'] } },
    inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Back_Gusset_Unit*'] }, how: { kind: 'place', dir: '+y', distance: 20 }, together: true }] },
  { id: 'ldoor_frame', verb: 'join', chapter: 'Assemble', base: { part: { name: 'FL_*mm_upright_x6', in: ['*_Left_Flap'] } },
    inputs: [{ part: { name: '[a]_knuckle_c_x2', in: ['*_Left_Flap'] }, how: { kind: 'place', dir: '-y', distance: 20 } }, { part: { name: 'M3X16 SHCS', in: ['*Knuckle_Unit_Flap_C*'] }, how: { kind: 'screw', distance: 20 } }] },
] }));

test.after(() => {
  closeReads();
  fs.rmSync(root, { recursive: true, force: true });
});

test('a read is refused with a reason before any geometry is read', async () => {
  const absent = await handle({ op: 'obstruction', dataset: 'enclosure', config: FL, at: 'prep_corner', part: SCREW, dir: 'head' } as never) as Json;
  assert.equal(absent.ok, false);
  assert.deepEqual(codes(absent), ['NOT_PRESENT'], why(absent));
  const many = await handle({ op: 'obstruction', dataset: 'enclosure', config: FL, at: 'ldoor_frame', part: 'M3X16 SHCS', dir: 'head' } as never) as Json;
  assert.deepEqual(codes(many), ['AMBIGUOUS_PART'], why(many));
  assert.ok((many['problems'][0].alternatives as string[]).some(a => a.includes(SCREW)), 'the alternatives name each screw by its occurrence');
  const bad = await handle({ op: 'obstruction', dataset: 'enclosure', config: FL, part: STRAIGHT, dir: 'head' } as never) as Json;
  assert.deepEqual(codes(bad), ['BAD_DIRECTION'], 'a straight has no head side');
  const base = await handle({ op: 'obstruction', dataset: 'enclosure', config: FL, part: SCREW, dir: 'base:+z' } as never) as Json;
  assert.deepEqual(codes(base), ['BAD_DIRECTION'], 'base: needs a join');
  const join = await handle({ op: 'free-directions', dataset: 'enclosure', config: FL, at: 'no_such_join', part: SCREW } as never) as Json;
  assert.deepEqual(codes(join), ['UNKNOWN_JOIN']);
  const config = await handle({ op: 'distance', dataset: 'enclosure', config: 'FX 999', a: SCREW, b: STRAIGHT } as never) as Json;
  assert.deepEqual(codes(config), ['UNKNOWN_CONFIG']);
  const band = await handle({ op: 'rest-faces', dataset: 'enclosure', config: FL, part: STRAIGHT, tolerance: 0 }) as Json;
  assert.deepEqual(codes(band), ['BAD_SHAPE'], 'a rest-faces contact band is more than 0 mm');
  const facing = await handle({ op: 'section', dataset: 'enclosure', config: FL, around: STRAIGHT, radius: 40 }) as Json;
  assert.deepEqual(codes(facing), ['BAD_SHAPE'], why(facing));
  assert.match(facing['problems'][0].message, /plane\.normal, also with around/);
  assert.ok((facing['problems'][0].alternatives as string[]).some(a => a.includes('"around"') && a.includes('"normal"')), 'a complete around example');
});
