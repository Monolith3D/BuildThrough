// Headless tests for deriving a project decision tree from imported CAD hierarchy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  importedMatrixStructure,
  reconcileMatrixWithManifest,
  seedMatrixFromManifest
} from './matrix-seed.ts';
import { must } from './checked.ts';

function eq(actual:unknown, expected:unknown, msg:string){
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);
}

const manifest: import('./bom.ts').ManifestDocument={
  'example:1':{parts:[
    {occId:'occ_100_body', rel:['_I_Module_A:1','module_a_core:1','body:1']},
    {occId:'occ_100_coil', rel:['_I_Module_A:1','module_a_core:1','coil:1']},
    {occId:'occ_100_mount', rel:['_I_Module_A:1','module_a_rail_mount:1','bolt:1']},
    {occId:'occ_500_fixed', rel:['_II_Module_B:1','module_b_fixed_mount:1','plate:1']},
    {occId:'occ_500_floating', rel:['_II_Module_B:1','module_b_floating_mount:1','plate:1']}
  ]}
};

test('CAD top-level groups become tree sections and subassembly rows', () => {
  const imported=importedMatrixStructure(manifest);
  eq(imported.sections.map(section=>section.label), ['Module A','Module B'], 'CAD top-level groups become clean tree sections');
  eq(imported.rows.map(row=>row.name), [
    'module a core',
    'module a rail mount',
    'module b fixed mount',
    'module b floating mount'
  ], 'direct CAD children become subassembly rows in source order');
  eq(must(imported.rows.find(row=>row.name==='module a core'),'module a core row').occurrences, ['occ_100_body','occ_100_coil'], 'row records all imported occurrences in that subassembly');
});

test('IDs stay stable when manifest order changes', () => {
  const forward=seedMatrixFromManifest(manifest);
  const reversed=seedMatrixFromManifest({'example:1':{parts:[...must(must(manifest['example:1'],'example:1 entry').parts,'example:1 parts')].reverse()}});
  eq(forward.sections.map(section=>section.id), reversed.sections.map(section=>section.id), 'section IDs stay stable when manifest order changes');
  eq(forward.rows.map(row=>row.id), reversed.rows.map(row=>row.id), 'subassembly IDs stay stable when manifest order changes');
});

test('reconcile preserves authored content and adds new subassemblies', () => {
  const seeded=seedMatrixFromManifest(manifest);
  const coreUnit=must(seeded.rows.find(row=>row.name==='module a core'),'module a core row');
  coreUnit.cells={kit:{vendor:'need'}};
  seeded.axes=[{id:'kit', label:'Kit', values:[{code:'vendor', label:'Vendor', default:true}]}];
  seeded.sections.unshift({id:'manual', label:'Manual'});
  seeded.rows.unshift({id:'manual_row', name:'Manual row', section:'manual', kind:'subassembly', cells:{}});
  const changedManifest=JSON.parse(JSON.stringify(manifest)) as Record<'example:1',{parts:import('./bom.ts').ManifestPart[]}>;
  changedManifest['example:1'].parts.push({occId:'occ_500_side', rel:['_II_Module_B:1','module_b_side_mount:1','bolt:1']});
  const result=reconcileMatrixWithManifest(seeded,changedManifest);
  eq(result.document.axes, seeded.axes, 'reconcile preserves authored option fields');
  eq(must(result.document.rows.find(row=>row.name==='module a core'),'module a core row').cells, {kit:{vendor:'need'}}, 'reconcile preserves authored row rules');
  eq(result.document.rows.some(row=>row.id==='manual_row'), true, 'reconcile preserves manual rows');
  eq(result.document.rows.some(row=>row.name==='module b side mount'), true, 'reconcile adds newly imported subassemblies');
  eq(result.createdRows, 1, 'reconcile reports the newly imported subassembly');
});

test('reconcile ignores export wrappers and keeps established rows', () => {
  const existing={
    version:1,
    axes:[],
    sections:[{id:'sec_units',label:'Drive units',sourceType:'cad-section',sourcePath:'_I_Drive_units'}],
    rows:[{
      id:'sub_kit',name:'Kit unit',section:'sec_units',sourceType:'cad-subassembly',
      sourcePath:'_I_Drive_units+_9_Kit_unit',cells:{mode:{S:'need'}},occurrences:['occ_old']
    }]
  };
  const wrapped={'project:1':{parts:[
    {occId:'occ_new',rel:['Machined_Assemblies:1','_I_Drive_units:1','_9_Kit_unit:1','Bolt:1']},
    {occId:'occ_added',rel:['Machined_Assemblies:1','_I_Drive_units:1','_10_Kit_unit:1','Bolt:2']},
    {occId:'occ_fixture',rel:['Testing:1','Fixture:1','Bolt:3']}
  ]}};
  const result=reconcileMatrixWithManifest(existing,wrapped).document;
  eq(result.sections.map(section=>section.sourcePath),['_I_Drive_units'],'reconcile ignores export wrappers and unrelated new top-level sections');
  eq(result.rows.map(row=>row.sourcePath),['_I_Drive_units+_10_Kit_unit','_I_Drive_units+_9_Kit_unit'],'reconcile roots imported rows at an established CAD section');
  eq(must(result.rows.find(row=>row.sourcePath==='_I_Drive_units+_9_Kit_unit'),'Kit unit row').id,'sub_kit','reconcile retains an established row id');
  eq(must(result.rows.find(row=>row.sourcePath==='_I_Drive_units+_9_Kit_unit'),'Kit unit row').cells,{mode:{S:'need'}},'reconcile retains established row rules through wrappers');
});

test('a recovered native CAD row retires its temporary fallback', () => {
  const existing={version:1,axes:[],sections:[],rows:[{
    id:'temporary_crossbar',section:'manual',name:'Temporary crossbar',cells:{},occurrences:['occ_old'],
    supersededBySourcePath:'_XI_Rails+_Crossbar_assembly'
  }]};
  const native={'project:1':{parts:[{
    occId:'occ_native',rel:['Document:1','_XI_Rails:1','_Crossbar_assembly:1','Beam:1']
  }]}};
  const result=reconcileMatrixWithManifest(existing,native).document;
  eq(result.rows.some(row=>row.id==='temporary_crossbar'),false,'a recovered native CAD row retires its explicit temporary fallback');
  eq(must(result.rows.find(row=>row.sourcePath==='_XI_Rails+_Crossbar_assembly'),'Crossbar row').occurrences,['occ_native'],'the recovered native row owns its imported occurrence');
});

test('a row whose CAD path changed keeps the cells of the approved row with its occurrences', () => {
  // A new export renamed the wrappers above two retained parts: their rows come back under new paths with the same
  // occurrence, and the one-version need each was approved with stays.
  const before:import('./bom.ts').ManifestDocument={'project:1':{parts:[
    {occId:'occ_trim', rel:['_Version_B:1','Printed_trim:1']},
    {occId:'occ_support', rel:['_Version_B:1','Printed_support:1']},
  ]}};
  const approved=seedMatrixFromManifest(before);
  approved.rows.forEach(row=>{ row.cells={version:{B:'need'}}; });
  const renamed:import('./bom.ts').ManifestDocument={'project:1':{parts:[
    {occId:'occ_trim', rel:['_Version_B:1','Trim - renamed:1']},
    {occId:'occ_support', rel:['_Version_B:1','Support - renamed:1']},
    {occId:'occ_new', rel:['_Version_B:1','New bracket:1']},
  ]}};
  const rows=reconcileMatrixWithManifest(approved,renamed).document.rows;
  for(const occurrence of ['occ_trim','occ_support']){
    eq(must(rows.find(row=>row.occurrences?.includes(occurrence)),occurrence).cells, {version:{B:'need'}}, `${occurrence} keeps its approved cell`);
  }
  eq(must(rows.find(row=>row.occurrences?.includes('occ_new')),'the new row').cells, {}, 'a new part starts with no cells');
});

test('an approved row kept by its own path is not taken again by another row holding its old occurrences', () => {
  const before:import('./bom.ts').ManifestDocument={'project:1':{parts:[
    {occId:'occ_a', rel:['_Version_B:1','A:1']},
    {occId:'occ_b', rel:['_Version_B:1','B:1']},
  ]}};
  const approved=seedMatrixFromManifest(before);
  approved.rows.forEach(row=>{ row.cells={version:{B:'need'}}; });
  const next:import('./bom.ts').ManifestDocument={'project:1':{parts:[
    {occId:'occ_a2', rel:['_Version_B:1','A:1']},
    {occId:'occ_a', rel:['_Version_B:1','C:1']},
  ]}};
  const rows=reconcileMatrixWithManifest(approved,next).document.rows;
  const ids=rows.map(row=>row.id);
  eq(new Set(ids).size, ids.length, 'every row keeps its own id');
  eq(must(rows.find(row=>row.occurrences?.includes('occ_a')),'the moved part').cells, {}, 'a row whose approved row is kept by its path starts with no cells');
});

test('after a rename keeps a row, a new part at the old path starts as its own row', () => {
  const approved=seedMatrixFromManifest({'project:1':{parts:[
    {occId:'occ_a', rel:['_Version_B:1','A:1']},
    {occId:'occ_b', rel:['_Version_B:1','B:1']},
  ]}});
  approved.rows.forEach(row=>{ row.cells={version:{B:'need'}}; });
  const renamed=reconcileMatrixWithManifest(approved,{'project:1':{parts:[
    {occId:'occ_a', rel:['_Version_B:1','C:1']},
    {occId:'occ_b', rel:['_Version_B:1','B:1']},
  ]}}).document;
  const rows=reconcileMatrixWithManifest(renamed,{'project:1':{parts:[
    {occId:'occ_a', rel:['_Version_B:1','C:1']},
    {occId:'occ_b', rel:['_Version_B:1','B:1']},
    {occId:'occ_x', rel:['_Version_B:1','A:1']},
  ]}}).document.rows;
  const ids=rows.map(row=>row.id);
  eq(new Set(ids).size, ids.length, 'every row keeps its own id');
  eq(must(rows.find(row=>row.occurrences?.includes('occ_a')),'the renamed part').cells, {version:{B:'need'}}, 'the renamed part keeps its approved cell');
  eq(must(rows.find(row=>row.occurrences?.includes('occ_x')),'the new part').cells, {}, 'the new part at the old path starts with no cells');
});

test('a new part at a renamed row\'s first path never takes that row by its id', () => {
  const approved=seedMatrixFromManifest({'project:1':{parts:[{occId:'occ_a', rel:['_Version_B:1','A:1']}]}});
  approved.rows.forEach(row=>{ row.cells={version:{B:'need'}}; });
  const renamed=reconcileMatrixWithManifest(approved,{'project:1':{parts:[{occId:'occ_a', rel:['_Version_B:1','C:1']}]}}).document;
  const twice=reconcileMatrixWithManifest(renamed,{'project:1':{parts:[
    {occId:'occ_a', rel:['_Version_B:1','D:1']},
    {occId:'occ_x', rel:['_Version_B:1','A:1']},
  ]}}).document.rows;
  eq(must(twice.find(row=>row.occurrences?.includes('occ_a')),'renamed twice').cells, {version:{B:'need'}}, 'a part renamed twice keeps its approved cell');
  eq(must(twice.find(row=>row.occurrences?.includes('occ_x')),'new at A').cells, {}, 'the new part at the first path starts with no cells');
  eq(new Set(twice.map(row=>row.id)).size, twice.length, 'every row keeps its own id');
  const gone=reconcileMatrixWithManifest(renamed,{'project:1':{parts:[{occId:'occ_x', rel:['_Version_B:1','A:1']}]}}).document.rows;
  eq(must(gone.find(row=>row.occurrences?.includes('occ_x')),'new at A after removal').cells, {}, 'a new part at the first path never inherits the cells of a removed renamed part');
});

test('segment, label, id, path fallback, and reconcile edge cases stay deterministic', async () => {
  const { matrixSourceLabel, matrixSourceSegment, stableMatrixId } = await import('./matrix-seed.ts');
  assert.equal(matrixSourceSegment('  Part_A:12  '), 'Part_A');
  assert.equal(matrixSourceSegment('Part_B#34'), 'Part_B');
  assert.equal(matrixSourceSegment('Part:abc'), 'Part:abc');
  assert.equal(matrixSourceSegment(null), '');
  assert.equal(matrixSourceLabel('_IV__Front--Mount_Plate:2'), 'Front Mount Plate');
  assert.equal(matrixSourceLabel('12_Bracket#3'), 'Bracket');
  assert.match(stableMatrixId('sec', 'chassis'), /^sec_[0-9a-f]{8}$/);
  assert.equal(stableMatrixId('sec', null), stableMatrixId('sec', ''));

  const fallbackManifest = {
    'fallback_doc:1': {
      variant: 'Variant_Alpha:1',
      parts: [
        { occId: ' occ_1 ', sourcePath: 'Root:1+_I_Beta:1+Sub_One:2+Leaf:1' },
        { occId: 'occ_1', sourcePath: 'Root:1+_I_Beta:1+Sub_One:2+Leaf:2' },
        { occId: 'occ_2', path: 'Single_Node:1' },
        { occId: 'occ_3' },
      ],
    },
    'doc_only:1': {
      doc: 'Doc_Group:2',
      parts: [{ occId: 'occ_4' }],
    },
    'empty_key': {
      parts: [{ occId: 'occ_5', rel: [] }],
    },
    'tie_case:1': {
      parts: [
        { occId: 'occ_a', rel: ['_V_alpha:1', 'Item:1'] },
        { occId: 'occ_b', rel: ['_I_Alpha:1', 'Item:1'] },
      ],
    },
  } as unknown as import('./bom.ts').ManifestDocument;
  const imported = importedMatrixStructure(fallbackManifest);
  assert.ok(imported.sections.some(s => s.sourcePath === 'Variant_Alpha'));
  assert.ok(imported.sections.some(s => s.sourcePath === 'Doc_Group'));
  assert.ok(imported.sections.some(s => s.sourcePath === 'empty_key'));
  assert.ok(imported.sections.some(s => s.sourcePath === 'Single_Node'));
  const subOne = must(imported.rows.find(r => r.sourcePath === '_I_Beta+Sub_One'), 'Sub_One row');
  assert.deepEqual(subOne.occurrences, ['occ_1']);
  assert.equal(subOne.kind, 'subassembly');
  const alphaIdx = imported.sections.findIndex(s => s.sourcePath === '_I_Alpha');
  const lowerIdx = imported.sections.findIndex(s => s.sourcePath === '_V_alpha');
  assert.ok(alphaIdx >= 0 && lowerIdx > alphaIdx);
  assert.deepEqual(importedMatrixStructure(null), { sections: [], rows: [] });

  const fromInvalidDoc = reconcileMatrixWithManifest([] as unknown as import('./matrix-seed.ts').SeedMatrixDocument, manifest);
  assert.equal(fromInvalidDoc.document.version, 1);
  assert.equal(fromInvalidDoc.changed, true);
  assert.equal(fromInvalidDoc.createdSections, 2);
  assert.equal(fromInvalidDoc.createdRows, 4);
  assert.equal(fromInvalidDoc.importedSections, 2);
  assert.equal(fromInvalidDoc.importedRows, 4);
  const stable = reconcileMatrixWithManifest(fromInvalidDoc.document, manifest);
  assert.equal(stable.changed, false);
  assert.equal(stable.createdSections, 0);
  assert.equal(stable.createdRows, 0);

  const corrupt = JSON.parse(JSON.stringify(fromInvalidDoc.document)) as import('./matrix-seed.ts').SeedMatrixDocument;
  corrupt.version = Number.NaN;
  const firstRow = must(corrupt.rows[0], 'first row');
  firstRow.cells = ['not-an-object'] as unknown as Record<string, Record<string, 'need' | 'forbid'>>;
  const firstSec = must(corrupt.sections[0], 'first section');
  corrupt.sections.push('manual_string_section' as unknown as import('./matrix-document.ts').MatrixSection);
  corrupt.sections.push(firstSec.id as unknown as import('./matrix-document.ts').MatrixSection);
  const byIdRow = { ...must(corrupt.rows[1], 'second row'), sourcePath: 'stale+path', occurrences: [], cells: { k: { v: 'need' as const } } };
  corrupt.rows[1] = byIdRow;
  corrupt.rows.push({ id: must(firstRow.id, 'first row id'), name: 'Manual duplicate id', section: 'manual', kind: 'subassembly', cells: {} });
  const repaired = reconcileMatrixWithManifest(corrupt, manifest);
  assert.equal(repaired.document.version, 1);
  const stringVersion = { ...JSON.parse(JSON.stringify(fromInvalidDoc.document)), version: '2' } as unknown as import('./matrix-seed.ts').SeedMatrixDocument;
  assert.equal(reconcileMatrixWithManifest(stringVersion, manifest).document.version, 1);
  assert.deepEqual(must(repaired.document.rows.find(r => r.id === firstRow.id), 'repaired row').cells, {});
  assert.deepEqual(must(repaired.document.rows.find(r => r.id === byIdRow.id), 'matched by id').cells, { k: { v: 'need' } });
  assert.equal(repaired.document.rows.filter(r => r.id === firstRow.id).length, 1);
  assert.ok(repaired.document.sections.includes('manual_string_section' as unknown as import('./matrix-document.ts').MatrixSection));
  assert.equal(repaired.document.sections.filter(s => (typeof s === 'string' ? s : s.id) === firstSec.id).length, 1);
});

