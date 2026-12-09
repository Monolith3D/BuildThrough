// Headless tests for deriving a project decision tree from imported CAD hierarchy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  importedMatrixStructure,
  reconcileMatrixWithManifest,
  seedMatrixFromManifest
} from './matrix-seed.js';
import { must } from './checked.js';

function eq(actual:unknown, expected:unknown, msg:string){
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);
}

const manifest: import('./bom.js').ManifestDocument={
  'example:1':{parts:[
    {occId:'occ_100_body', rel:['_I_100W_Heaters:1','100W_heater:1','body:1']},
    {occId:'occ_100_coil', rel:['_I_100W_Heaters:1','100W_heater:1','coil:1']},
    {occId:'occ_100_mount', rel:['_I_100W_Heaters:1','100W_extrusion_mount_hardware:1','bolt:1']},
    {occId:'occ_500_fixed', rel:['_II_500W_Heaters:1','500W_fixed_gantry_mount:1','plate:1']},
    {occId:'occ_500_flying', rel:['_II_500W_Heaters:1','500W_flying_gantry_mount:1','plate:1']}
  ]}
};

test('CAD top-level groups become tree sections and subassembly rows', () => {
  const imported=importedMatrixStructure(manifest);
  eq(imported.sections.map(section=>section.label), ['100W Heaters','500W Heaters'], 'CAD top-level groups become clean tree sections');
  eq(imported.rows.map(row=>row.name), [
    '100W extrusion mount hardware',
    '100W heater',
    '500W fixed gantry mount',
    '500W flying gantry mount'
  ], 'direct CAD children become subassembly rows in source order');
  eq(must(imported.rows.find(row=>row.name==='100W heater'),'100W heater row').occurrences, ['occ_100_body','occ_100_coil'], 'row records all imported occurrences in that subassembly');
});

test('IDs stay stable when manifest order changes', () => {
  const forward=seedMatrixFromManifest(manifest);
  const reversed=seedMatrixFromManifest({'example:1':{parts:[...must(must(manifest['example:1'],'example:1 entry').parts,'example:1 parts')].reverse()}});
  eq(forward.sections.map(section=>section.id), reversed.sections.map(section=>section.id), 'section IDs stay stable when manifest order changes');
  eq(forward.rows.map(row=>row.id), reversed.rows.map(row=>row.id), 'subassembly IDs stay stable when manifest order changes');
});

test('reconcile preserves authored content and adds new subassemblies', () => {
  const seeded=seedMatrixFromManifest(manifest);
  const heater=must(seeded.rows.find(row=>row.name==='100W heater'),'100W heater row');
  heater.cells={kit:{vendor:'need'}};
  seeded.axes=[{id:'kit', label:'Kit', values:[{code:'vendor', label:'Vendor', default:true}]}];
  seeded.sections.unshift({id:'manual', label:'Manual'});
  seeded.rows.unshift({id:'manual_row', name:'Manual row', section:'manual', kind:'subassembly', cells:{}});
  const changedManifest=JSON.parse(JSON.stringify(manifest)) as Record<'example:1',{parts:import('./bom.js').ManifestPart[]}>;
  changedManifest['example:1'].parts.push({occId:'occ_500_panel', rel:['_II_500W_Heaters:1','500W_panel_mount_hardware:1','bolt:1']});
  const result=reconcileMatrixWithManifest(seeded,changedManifest);
  eq(result.document.axes, seeded.axes, 'reconcile preserves authored option fields');
  eq(must(result.document.rows.find(row=>row.name==='100W heater'),'100W heater row').cells, {kit:{vendor:'need'}}, 'reconcile preserves authored row rules');
  eq(result.document.rows.some(row=>row.id==='manual_row'), true, 'reconcile preserves manual rows');
  eq(result.document.rows.some(row=>row.name==='500W panel mount hardware'), true, 'reconcile adds newly imported subassemblies');
  eq(result.createdRows, 1, 'reconcile reports the newly imported subassembly');
});

test('reconcile ignores export wrappers and keeps established rows', () => {
  const existing={
    version:1,
    axes:[],
    sections:[{id:'sec_axes',label:'X axes',sourceType:'cad-section',sourcePath:'_I_X_axes'}],
    rows:[{
      id:'sub_kit',name:'Kit X axis',section:'sec_axes',sourceType:'cad-subassembly',
      sourcePath:'_I_X_axes+_9_Kit_X_axis',cells:{drive:{'2':'need'}},occurrences:['occ_old']
    }]
  };
  const wrapped={'project:1':{parts:[
    {occId:'occ_new',rel:['Milled_Assemblies:1','_I_X_axes:1','_9_Kit_X_axis:1','Bolt:1']},
    {occId:'occ_added',rel:['Milled_Assemblies:1','_I_X_axes:1','_10_Kit_X_axis:1','Bolt:2']},
    {occId:'occ_fixture',rel:['Testing:1','Fixture:1','Bolt:3']}
  ]}};
  const result=reconcileMatrixWithManifest(existing,wrapped).document;
  eq(result.sections.map(section=>section.sourcePath),['_I_X_axes'],'reconcile ignores export wrappers and unrelated new top-level sections');
  eq(result.rows.map(row=>row.sourcePath),['_I_X_axes+_10_Kit_X_axis','_I_X_axes+_9_Kit_X_axis'],'reconcile roots imported rows at an established CAD section');
  eq(must(result.rows.find(row=>row.sourcePath==='_I_X_axes+_9_Kit_X_axis'),'Kit X axis row').id,'sub_kit','reconcile retains an established row id');
  eq(must(result.rows.find(row=>row.sourcePath==='_I_X_axes+_9_Kit_X_axis'),'Kit X axis row').cells,{drive:{'2':'need'}},'reconcile retains established row rules through wrappers');
});

test('a recovered native CAD row retires its temporary fallback', () => {
  const existing={version:1,axes:[],sections:[],rows:[{
    id:'temporary_x_beam',section:'manual',name:'Temporary X beam',cells:{},occurrences:['occ_old'],
    supersededBySourcePath:'_XI_Frames+_X-extrusion_assembly'
  }]};
  const native={'project:1':{parts:[{
    occId:'occ_native',rel:['Document:1','_XI_Frames:1','_X-extrusion_assembly:1','Beam:1']
  }]}};
  const result=reconcileMatrixWithManifest(existing,native).document;
  eq(result.rows.some(row=>row.id==='temporary_x_beam'),false,'a recovered native CAD row retires its explicit temporary fallback');
  eq(must(result.rows.find(row=>row.sourcePath==='_XI_Frames+_X-extrusion_assembly'),'X-extrusion row').occurrences,['occ_native'],'the recovered native row owns its imported occurrence');
});

test('a row whose CAD path changed keeps the cells of the approved row with its occurrences', () => {
  // A new export renamed the wrappers above two retained parts: their rows come back under new paths with the same
  // occurrence, and the one-version need each was approved with stays.
  const before:import('./bom.js').ManifestDocument={'project:1':{parts:[
    {occId:'occ_trim', rel:['_Version_B:1','Printed_trim:1']},
    {occId:'occ_support', rel:['_Version_B:1','Printed_support:1']},
  ]}};
  const approved=seedMatrixFromManifest(before);
  approved.rows.forEach(row=>{ row.cells={version:{B:'need'}}; });
  const renamed:import('./bom.js').ManifestDocument={'project:1':{parts:[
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
  const before:import('./bom.js').ManifestDocument={'project:1':{parts:[
    {occId:'occ_a', rel:['_Version_B:1','A:1']},
    {occId:'occ_b', rel:['_Version_B:1','B:1']},
  ]}};
  const approved=seedMatrixFromManifest(before);
  approved.rows.forEach(row=>{ row.cells={version:{B:'need'}}; });
  const next:import('./bom.js').ManifestDocument={'project:1':{parts:[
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

