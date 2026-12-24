// The rows of a decision matrix follow the imported CAD: what a new import adds, keeps and drops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ManifestDocument } from './bom.js';
import type { MatrixSection } from './matrix-document.js';
import { importedMatrixStructure, matrixSourceLabel, matrixSourceSegment, reconcileMatrixWithManifest, seedMatrixFromManifest, stableMatrixId, type SeedMatrixDocument } from './matrix-seed.js';
import { must } from './checked.js';

/** A model from the path of each part, in order. */
const model = (parts: Record<string, string>): ManifestDocument => ({ 'project:1': { parts: Object.entries(parts).map(([occId, path]) => ({ occId, rel: path.split('+').map(name => name + ':1') })) } });
const MODULES = { core_body: '_I_Module_A+module_a_core+body', core_coil: '_I_Module_A+module_a_core+coil', mount: '_I_Module_A+module_a_rail_mount+bolt', fixed: '_II_Module_B+module_b_fixed_mount+plate', floating: '_II_Module_B+module_b_floating_mount+plate' };
const imported = (doc: SeedMatrixDocument, parts: Record<string, string>) => reconcileMatrixWithManifest(doc, model(parts)).document;
/** The cells and the id of the row that holds a part now. */
const rowOf = (doc: SeedMatrixDocument, occurrence: string) => must(doc.rows.find(({ occurrences }) => occurrences?.includes(occurrence)), occurrence);
const NEEDED = { version: { B: 'need' as const } };
/** A matrix whose every row is approved for version B. */
const approved = (parts: Record<string, string>): SeedMatrixDocument => { const doc = seedMatrixFromManifest(model(parts)); doc.rows.forEach(row => { row.cells = structuredClone(NEEDED); }); return doc; };

test('the groups of the CAD are the sections, and what is in them the rows, with ids that do not depend on the order', () => {
  const { sections, rows } = importedMatrixStructure(model(MODULES));
  assert.deepEqual([sections.map(({ label }) => label), rows.map(({ name, occurrences }) => [name, occurrences])], [['Module A', 'Module B'], [['module a core', ['core_body', 'core_coil']], ['module a rail mount', ['mount']], ['module b fixed mount', ['fixed']], ['module b floating mount', ['floating']]]]);
  const ids = (parts: Record<string, string>) => { const doc = seedMatrixFromManifest(model(parts)); return [doc.sections, doc.rows].map(list => list.map(({ id }) => id)); };
  assert.deepEqual(ids(Object.fromEntries(Object.entries(MODULES).reverse())), ids(MODULES));
  assert.deepEqual(importedMatrixStructure(null), { sections: [], rows: [] });
});

test('another import adds what is new and keeps what was decided', () => {
  const doc = seedMatrixFromManifest(model(MODULES));
  rowOf(doc, 'core_body').cells = { kit: { vendor: 'need' } };
  doc.axes = [{ id: 'kit', label: 'Kit', values: [{ code: 'vendor', label: 'Vendor', default: true }] }];
  doc.sections.unshift({ id: 'manual', label: 'Manual' });
  doc.rows.unshift({ id: 'manual_row', name: 'Manual row', section: 'manual', kind: 'subassembly', cells: {} });
  const { document, createdRows } = reconcileMatrixWithManifest(doc, model({ ...MODULES, side: '_II_Module_B+module_b_side_mount+bolt' }));
  assert.deepEqual([document.axes, rowOf(document, 'core_body').cells, document.rows.some(({ id }) => id === 'manual_row'), rowOf(document, 'side').name, createdRows], [doc.axes, { kit: { vendor: 'need' } }, true, 'module b side mount', 1]);
});

test('an import keeps the marks of a row, without the parts that are gone', () => {
  const doc = seedMatrixFromManifest(model(MODULES)), row = rowOf(doc, 'core_body'), kept = row.occurrences?.[0] ?? '';
  Object.assign(row, { background: [kept, 'gone'], duplicates: ['gone'], note: 'It stands behind the frame.' });
  const { background, duplicates, note } = rowOf(reconcileMatrixWithManifest(doc, model(MODULES)).document, 'core_body');
  assert.deepEqual([background, duplicates, note], [[kept], [], 'It stands behind the frame.']);
});

test('a folder around the assembly changes nothing, and a stand-in row leaves when its real one arrives', () => {
  const known: SeedMatrixDocument = { version: 1, axes: [], sections: [{ id: 'sec_units', label: 'Drive units', sourceType: 'cad-section', sourcePath: '_I_Drive_units' }], rows: [{ id: 'sub_kit', name: 'Kit unit', section: 'sec_units', sourceType: 'cad-subassembly', sourcePath: '_I_Drive_units+_9_Kit_unit', cells: NEEDED, occurrences: ['old'] }] };
  const wrapped = imported(known, { fresh: 'Machined+_I_Drive_units+_9_Kit_unit+Bolt', added: 'Machined+_I_Drive_units+_10_Kit_unit+Bolt', fixture: 'Testing+Fixture+Bolt' });
  assert.deepEqual([wrapped.sections.map(({ sourcePath }) => sourcePath), wrapped.rows.map(({ sourcePath }) => sourcePath)], [['_I_Drive_units'], ['_I_Drive_units+_10_Kit_unit', '_I_Drive_units+_9_Kit_unit']]);
  assert.deepEqual([rowOf(wrapped, 'fresh').id, rowOf(wrapped, 'fresh').cells], ['sub_kit', NEEDED]);
  const standIn: SeedMatrixDocument = { version: 1, axes: [], sections: [], rows: [{ id: 'stand_in', section: 'manual', name: 'Crossbar', cells: {}, occurrences: ['old'], supersededBySourcePath: '_XI_Rails+_Crossbar' }] };
  assert.deepEqual(imported(standIn, { real: 'Document+_XI_Rails+_Crossbar+Beam' }).rows.map(({ sourcePath, occurrences }) => [sourcePath, occurrences]), [['_XI_Rails+_Crossbar', ['real']]]);
});

test('a row belongs to its parts: it follows them through a new name and is never handed to another part', () => {
  const cells = (doc: SeedMatrixDocument, ...parts: string[]) => { assert.equal(new Set(doc.rows.map(({ id }) => id)).size, doc.rows.length, 'every row has its own id'); return parts.map(part => rowOf(doc, part).cells); };
  const start = approved({ a: 'V+A', b: 'V+B' }), renamed = imported(start, { a: 'V+C', b: 'V+B' });
  assert.deepEqual(cells(imported(start, { a: 'V+A renamed', b: 'V+B renamed', c: 'V+New' }), 'a', 'b', 'c'), [NEEDED, NEEDED, {}]);
  assert.deepEqual(cells(imported(start, { a2: 'V+A', a: 'V+C' }), 'a2', 'a'), [NEEDED, {}], 'a row that is still at its place is not given away');
  assert.deepEqual(cells(imported(renamed, { a: 'V+C', b: 'V+B', x: 'V+A' }), 'a', 'x'), [NEEDED, {}], 'a new part at the old place starts with nothing decided');
  assert.deepEqual(cells(imported(renamed, { a: 'V+D', x: 'V+A' }), 'a', 'x'), [NEEDED, {}], 'also after a second new name');
  assert.deepEqual(cells(imported(renamed, { x: 'V+A' }), 'x'), [{}], 'and when the old part is gone');
});

test('a row holds the parts under its own assembly and no other, whatever was written into it', () => {
  const joints = { first: '_VI_Z_joints+_1_FT+Screw', second: '_VI_Z_joints+_2_NP+Screw' }, doc = seedMatrixFromManifest(model(joints)), of = (own: SeedMatrixDocument, path: string) => own.rows.find(({ id }) => id === stableMatrixId('sub', path))?.occurrences ?? [];
  assert.deepEqual([of(doc, '_VI_Z_joints+_1_FT'), of(doc, '_VI_Z_joints+_2_NP')], [['first'], ['second']]);
  rowOf(doc, 'second').occurrences = ['first'];
  const after = imported(doc, { first: joints.first });
  assert.deepEqual([of(after, '_VI_Z_joints+_1_FT'), of(after, '_VI_Z_joints+_2_NP').includes('first')], [['first'], false]);
});

test('names are read without the counters and numbers of the CAD, and ids are short and stable', () => {
  assert.deepEqual(['  Part_A:12  ', 'Part_B#34', 'Part:abc', null].map(matrixSourceSegment), ['Part_A', 'Part_B', 'Part:abc', '']);
  assert.deepEqual(['_IV__Front--Mount_Plate:2', '12_Bracket#3'].map(matrixSourceLabel), ['Front Mount Plate', 'Bracket']);
  assert.match(stableMatrixId('sec', 'chassis'), /^sec_[0-9a-f]{8}$/);
  assert.equal(stableMatrixId('sec', null), stableMatrixId('sec', ''));
});

test('a model that says little about where its parts are still gives rows', () => {
  const { sections, rows } = importedMatrixStructure({
    'fallback:1': { variant: 'Variant_Alpha:1', parts: [{ occId: ' occ_1 ', path: 'Root:1+_I_Beta:1+Sub_One:2+Leaf:1' }, { occId: 'occ_1', path: 'Root:1+_I_Beta:1+Sub_One:2+Leaf:2' }, { occId: 'occ_2', path: 'Single_Node:1' }, { occId: 'occ_3' }] },
    'doc_only:1': { doc: 'Doc_Group:2', parts: [{ occId: 'occ_4' }] }, empty_key: { parts: [{ occId: 'occ_5', rel: [] }] }, 'tie:1': { parts: [{ occId: 'a', rel: ['_V_alpha:1', 'Item:1'] }, { occId: 'b', rel: ['_I_Alpha:1', 'Item:1'] }] },
  }), paths = sections.map(({ sourcePath }) => sourcePath);
  for (const path of ['Variant_Alpha', 'Doc_Group', 'empty_key', 'Single_Node', '_I_Alpha']) assert.ok(paths.includes(path), path);
  assert.ok(paths.indexOf('_V_alpha') > paths.indexOf('_I_Alpha'), 'numbered groups come in the order of their numbers');
  const { occurrences, kind } = must(rows.find(({ sourcePath }) => sourcePath === '_I_Beta+Sub_One'), 'the row');
  assert.deepEqual([occurrences, kind], [['occ_1'], 'subassembly']);
});

test('a damaged matrix is put right, and a sound one is left as it is', () => {
  const manifest = model(MODULES), { document, ...made } = reconcileMatrixWithManifest([] as unknown as SeedMatrixDocument, manifest);
  assert.deepEqual([document.version, made], [1, { changed: true, createdSections: 2, createdRows: 4, importedSections: 2, importedRows: 4 }]);
  const { changed, createdSections, createdRows } = reconcileMatrixWithManifest(document, manifest);
  assert.deepEqual([changed, createdSections, createdRows], [false, 0, 0]);
  const broken = structuredClone(document), [first, second] = broken.rows as [SeedMatrixDocument['rows'][number], SeedMatrixDocument['rows'][number]], section = must(broken.sections[0], 'a section');
  broken.version = NaN;
  first.cells = ['not-an-object'] as never;
  Object.assign(second, { sourcePath: 'stale+path', occurrences: [], cells: NEEDED });
  broken.sections.push('manual' as unknown as MatrixSection, section.id as unknown as MatrixSection);
  broken.rows.push({ id: String(first.id), name: 'Again', section: 'manual', kind: 'subassembly', cells: {} });
  const { document: fixed } = reconcileMatrixWithManifest(broken, manifest), rows = (id: string) => fixed.rows.filter(row => row.id === id).map(({ cells }) => cells);
  assert.deepEqual([fixed.version, rows(must(first.id, 'its id')), rows(must(second.id, 'its id'))], [1, [{}], [NEEDED]]);
  assert.deepEqual([(fixed.sections as unknown[]).includes('manual'), fixed.sections.filter(own => (typeof own === 'string' ? own : own.id) === section.id).length], [true, 1]);
  assert.equal(reconcileMatrixWithManifest({ ...document, version: '2' } as unknown as SeedMatrixDocument, manifest).document.version, 1);
});
