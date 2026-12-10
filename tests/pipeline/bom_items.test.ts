// The BOM item rule set (pipeline/bom_items.ts) on fixtures and on the real Gantry manifest.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as bom from '../../pipeline/bom_items.ts';
import * as derived from '../../pipeline/refresh_derived_data.ts';
import { must } from '../../server/checked.ts';
import { parse } from '../../server/storage_json.ts';

type Dict = Record<string, unknown>;
// Type aliases rather than interfaces, so a document record casts to them.
/** A BOM row, the keys these tests read. */
type BomDataRow = {
  name: string; kind: string; quantity: number; componentId: string; geomId: string;
  mergedFrom?: string[]; categories: Record<string, string>;
};
/** One occurrence's entry in the BOM occurrence map. */
type OccurrenceEntry = { item: string; unit?: string };
/** A BOM items document. */
type BomDoc = { schemaVersion: number; data: BomDataRow[]; occurrences: Record<string, OccurrenceEntry>; rules: Dict };

function part(occ: string, comp: string, rel: string[], options: { componentId?: string; name?: string } = {}): Dict {
  const slug = comp.replace(/ /g, '_').toLowerCase();
  return {
    occId: occ, comp, name: options.name ?? rel[rel.length - 1], rel, path: rel.join('+'),
    componentId: options.componentId ?? 'cmp_' + slug, geomId: 'geo_' + slug,
  };
}

function fixtureParts(): Dict[] {
  return [
    // a plain leaf inside an organisation container: an item, one unit per occurrence
    part('occ_nut1', 'M5 T-nut', ['_III_Mounts:1', '_10_Printed_mount:1', 'M5 T-nut:1']),
    part('occ_nut2', 'M5 T-nut', ['_III_Mounts:1', '_10_Printed_mount:1', 'M5 T-nut:2']),
    // an underscore leaf on its own: nothing
    part('occ_belt', '_9mm_belt_FT', ['_V_Belts:1', '_11_9mm_belts:1', '_9mm_belt_FT:1']),
    // the all-bodies assembly: two bodies in one container occurrence make one unit, two occurrences two
    part('occ_m1a', '_stepper', ['_III_Mounts:1', '_10_Printed_mount:1', 'NEMA17 S45R:1', '_stepper:1']),
    part('occ_m1b', '_S45R shaft', ['_III_Mounts:1', '_10_Printed_mount:1', 'NEMA17 S45R:1', '_S45R shaft:1']),
    part('occ_m2a', '_stepper', ['_III_Mounts:1', '_10_Printed_mount:1', 'NEMA17 S45R:2', '_stepper:2']),
    part('occ_m2b', '_S45R shaft', ['_III_Mounts:1', '_10_Printed_mount:1', 'NEMA17 S45R:2', '_S45R shaft:2']),
    // a frame-like plain container: underscore leaves AND a sub-container, so nothing
    part('occ_ext1', '_HFSB5-2020-370', ['_XI_Frames:1', 'FI_250_Frame:1', '_HFSB5-2020-370:1']),
    part('occ_ext2', '_HFSB5-2020-330', ['_XI_Frames:1', 'FI_250_Frame:1', '_FI_Y_extrusion_assembly:1', '_HFSB5-2020-330:1']),
    // a brace-like plain container with plain leaves: the leaves only
    part('occ_br1', '2020_corner_bracket', ['_XI_Frames:1', 'FI_NP_rear_extrusion_brace:1', '2020_corner_bracket:1']),
    part('occ_br2', 'M5x8 BHCS__FI_NP_rear_extrusion_brace', ['_XI_Frames:1', 'FI_NP_rear_extrusion_brace:1', 'M5x8 BHCS:7'], { name: 'M5x8 BHCS:7' }),
    // the ignore list: by component name, and by the instance name of an export artefact
    part('occ_ign1', 'HFSB5-2020-500', ['_XI_Frames:1', 'FI_250_Frame:1', 'HFSB5-2020-500:1']),
    part('occ_ign2', 'MGN12_rail_300mm__SOLID', ['_XI_Frames:1', '_X-extrusion_assembly:5', '_MGN12 rail - 300mm:1', '=>[0:1:1:1739]:1'], { name: '=>[0:1:1:1739]' }),
    // the alias: two CAD names on one component read as the catalog name
    part('occ_shim1', 'M5x0.5mm shim', ['_IV_Rear:1', '_33_Kit_rear:1', 'M5x0.5mm shim:89'], { componentId: 'cmp_shim05' }),
    part('occ_shim2', 'Shim 0.5mm', ['_I_X_axes:1', '_4_Printed_X_axis:1', 'Shim 0.5mm:3'], { componentId: 'cmp_shim05' }),
  ];
}

const RULES = bom.BomRules.fromDocument({
  version: 1,
  ignoreComponents: ['HFSB5-2020-500', '=>[0:1:1:1739]'],
  aliases: { 'M5x0.5mm shim': 'Shim 0.5mm' },
  note: 'fixture',
});

function rowsByName(document: BomDoc): Record<string, BomDataRow> {
  return Object.fromEntries(document.data.map(row => [row.name, row]));
}

function assertRejects(document: unknown, why: string, build: (doc: unknown) => unknown = doc => bom.BomRules.fromDocument(doc)): void {
  assert.throws(() => build(document), bom.BomRulesError, `accepted ${why}`);
}

test('a plain leaf is an item, one unit per occurrence', () => {
  const doc = bom.bomItemsDocument(fixtureParts(), RULES) as BomDoc;
  const rows = rowsByName(doc);
  assert.equal(rows['M5 T-nut']?.quantity, 2);
  assert.equal(rows['M5 T-nut']?.kind, 'part');
  assert.equal(rows['M5 T-nut']?.componentId, 'cmp_m5_t-nut');
  assert.equal(rows['M5 T-nut']?.geomId, 'geo_m5_t-nut');
  assert.deepEqual(doc.occurrences.occ_nut1, { item: 'cmp_m5_t-nut' }, "a part's unit is the occurrence itself");
});

test('an underscore leaf is nothing', () => {
  const doc = bom.bomItemsDocument(fixtureParts(), RULES) as BomDoc;
  assert.ok(!doc.data.some(row => row.name.startsWith('_')));
  assert.ok(!('occ_belt' in doc.occurrences), 'an ignored body is absent from the occurrence map');
  assert.ok(!doc.data.some(row => row.name.toLowerCase().includes('belt')));
});

test('an all-bodies container is one item per container occurrence', () => {
  const doc = bom.bomItemsDocument(fixtureParts(), RULES) as BomDoc;
  const stepper = must(rowsByName(doc)['NEMA17 S45R'], 'the NEMA17 S45R row');
  assert.equal(stepper.kind, 'assembly');
  assert.equal(stepper.quantity, 2, 'two bodies per motor, two motors');
  assert.equal(stepper.componentId, 'asm:nema17-s45r');
  assert.equal(stepper.geomId, '');
  const unit = '_III_Mounts:1+_10_Printed_mount:1+NEMA17 S45R:1';
  assert.deepEqual(doc.occurrences.occ_m1a, { item: 'asm:nema17-s45r', unit });
  assert.deepEqual(doc.occurrences.occ_m1b, { item: 'asm:nema17-s45r', unit }, 'both bodies name the same unit');
  assert.notEqual(must(doc.occurrences.occ_m2a, 'the occ_m2a entry').unit, unit);
});

test('a frame-like container with a sub-container is nothing', () => {
  const doc = bom.bomItemsDocument(fixtureParts(), RULES) as BomDoc;
  assert.ok(!doc.data.some(row => row.name.startsWith('FI_250_Frame') || row.componentId === 'asm:fi-250-frame'));
  assert.ok(!('occ_ext1' in doc.occurrences) && !('occ_ext2' in doc.occurrences));
});

test('a configured pulley counts the complete assembly and the separate screws', () => {
  const name = 'GT2 20T 9mm pulley de-hubbed';
  const parts: Dict[] = [];
  for (const instance of [1, 2]) {
    const parent = ['_Mount:1', `${name}:${instance}`];
    for (const leaf of ['_GT2 20T toothed core:1', '_Pulley flange:1', '_Pulley flange:2', 'M4x2.5 set screw:1', 'M4x2.5 set screw:2']) {
      parts.push(part(`${instance}_${leaf}`, bom.instanceBaseName(leaf), [...parent, leaf]));
    }
  }
  const rules = bom.BomRules.fromDocument({ assemblyComponents: [name] });
  const document = bom.bomItemsDocument(parts, rules) as BomDoc;
  const rows = rowsByName(document);
  assert.deepEqual(new Set(Object.keys(rows)), new Set([name, 'M4x2.5 set screw']));
  assert.equal(rows[name]?.quantity, 2);
  assert.equal(rows[name]?.kind, 'assembly');
  assert.equal(rows['M4x2.5 set screw']?.quantity, 4);
  assert.ok(!(name in rowsByName(bom.bomItemsDocument(parts) as BomDoc)), 'mixed containers are not implicitly purchased');
  assert.deepEqual(bom.rulesFromBomDocument(document).echo(), rules.echo(), 'bundles retain explicit assembly rules');
  parts.push(part('nested', '_Body', ['_Mount:1', `${name}:1`, 'Subassembly:1', '_Body:1']));
  assert.ok(!(name in rowsByName(bom.bomItemsDocument(parts, rules) as BomDoc)), 'an explicit rule does not flatten subassemblies');
});

test('explicit assembly names are validated', () => {
  for (const invalid of ['Pulley', [''], ['_Frame'], [1]]) assertRejects({ assemblyComponents: invalid }, `assemblyComponents ${JSON.stringify(invalid)}`);
});

test('declared purchased units retain nested geometry and count complete occurrence paths', () => {
  const parts = fixtureParts();
  const baseline = bom.bomItemsDocument(parts, RULES) as BomDoc;
  const supplier: Dict[] = [];
  for (const instance of [1, 2]) {
    const root = [`_Electronics:${instance}`, 'Driver board:1'];
    supplier.push(part(`pcb${instance}`, 'PCB', [...root, 'PCB:1']));
    supplier.push(part(`pin${instance}`, '_Pin', [...root, 'Connector:1', '_Pin:1']));
    supplier.push(part(`screw${instance}`, 'M3 screw', [...root, 'M3 screw:1']));
  }
  supplier.push(part('outside', 'PCB', ['_Electronics:1', 'PCB:1']));
  supplier.push(part('outsideConnector', '_Pin', ['_Electronics:1', 'Connector:1', '_Pin:1']));
  const rules = bom.BomRules.fromDocument({ ...RULES.echo(), purchasedComponents: ['Driver board', 'Connector'], aliases: { ...RULES.aliases, 'Driver board': 'Purchased driver' } });
  const doc = bom.bomItemsDocument([...parts, ...supplier], rules) as BomDoc;
  const rows = rowsByName(doc);
  assert.equal(rows['Purchased driver']?.quantity, 2);
  assert.equal(rows['Purchased driver']?.kind, 'assembly');
  assert.equal(rows.PCB?.quantity, 1, 'the unrelated PCB remains a separate purchase');
  assert.equal(rows.Connector?.quantity, 1, 'the outermost declaration absorbs only its own nested unit');
  for (const instance of [1, 2]) for (const stem of ['pcb', 'pin', 'screw']) {
    assert.deepEqual(doc.occurrences[`${stem}${instance}`], { item: 'asm:driver-board', unit: `_Electronics:${instance}+Driver board:1` });
  }
  for (const [id, mapping] of Object.entries(baseline.occurrences)) assert.deepEqual(doc.occurrences[id], mapping);
  for (const row of baseline.data) assert.deepEqual(rows[row.name], row, 'default classification is unchanged');
  assert.deepEqual(bom.rulesFromBomDocument(doc).echo(), rules.echo());
  assert.deepEqual(rules.withCategories(new bom.CategoryRules()).echo(), rules.echo());
  assert.deepEqual(derived.bomDocument({ assembly: { parts: [...parts, ...supplier] } }, rules), doc, 'native generation uses the same unit mappings');
  const ordinary = bom.bomItemsDocument(supplier) as BomDoc;
  assert.equal(rowsByName(ordinary).PCB?.quantity, 3, 'supplier collapse is explicitly opt-in');
  assert.ok(!ordinary.data.some(row => row.componentId === 'asm:driver-board'));
});

test('purchased component declarations are validated and survive rule round trips', () => {
  for (const invalid of ['Board', [''], ['   '], [' _Frame'], [1], null]) assertRejects({ purchasedComponents: invalid }, `purchasedComponents ${JSON.stringify(invalid)}`);
  const rules = bom.BomRules.fromDocument({ purchasedComponents: [' Board '] });
  assert.equal(rules.isEmpty(), false);
  assert.deepEqual(rules.echo(), { version: 2, ignoreComponents: [], aliases: {}, purchasedComponents: ['Board'] });
  assert.deepEqual(bom.BomRules.fromDocument(rules.echo()).echo(), rules.echo());
});

test('a brace-like container contributes only its plain leaves', () => {
  const doc = bom.bomItemsDocument(fixtureParts(), RULES) as BomDoc;
  const rows = rowsByName(doc);
  assert.equal(rows['2020_corner_bracket']?.quantity, 1);
  assert.equal(rows['M5x8 BHCS']?.quantity, 1, 'the export suffix never reaches the row name');
  assert.ok(!doc.data.some(row => row.componentId === 'asm:vt-np-rear-extrusion-brace'));
});

test('an ignored container keeps its whole subtree out of the BOM', () => {
  const parts = [
    ...fixtureParts(),
    part('occ_stock1', '_Stock_rear_brace_L', ['_XI_Frames:1', '_Rear_extrusion_assembly_FI_FT:1', '_Stock_rear_brace_L:1']),
    part('occ_stock2', 'M5x10 BHCS', ['_XI_Frames:1', '_Rear_extrusion_assembly_FI_FT:1', 'M5x10 BHCS:1']),
    part('occ_stock3', 'M5 T-nut', ['_XI_Frames:1', '_Rear_extrusion_assembly_FI_FT:1', 'M5 T-nut:1']),
  ];
  const rules = bom.BomRules.fromDocument({ ...RULES.echo(), ignoreContainers: [' _Rear_extrusion_assembly_FI_FT '] });
  const doc = bom.bomItemsDocument(parts, rules) as BomDoc;
  const rows = rowsByName(doc);
  assert.equal(rows['M5 T-nut']?.quantity, 2, 'the T-nuts elsewhere still count, the stock bracket ones do not');
  assert.ok(!('M5x10 BHCS' in rows), 'the stock bracket screws are no item');
  for (const occ of ['occ_stock1', 'occ_stock2', 'occ_stock3']) assert.ok(!(occ in doc.occurrences), occ);
  assert.deepEqual(rules.echo().ignoreContainers, ['_Rear_extrusion_assembly_FI_FT']);
  assert.deepEqual(bom.BomRules.fromDocument(rules.echo()).echo(), rules.echo());
  for (const invalid of ['_Box', [''], [1], null]) assertRejects({ ignoreContainers: invalid }, `ignoreContainers ${JSON.stringify(invalid)}`);
});

test('a separate part counts on its own line inside its container', () => {
  const parts = [
    ...fixtureParts(),
    // the nut a lead screw stepper ships with, beside the screw that fastens it, and the same nut bought for the other screws
    part('occ_nut_rear', 'TR8x8 Nut', ['_Bed:1', '_Rear_nut_assembly:1', 'TR8x8 Nut:2']),
    part('occ_nut_rear_screw', 'M5x8 BHCS', ['_Bed:1', '_Rear_nut_assembly:1', 'M5x8 BHCS:1'], { componentId: 'cmp_m5x8_bhcs__vt_np_rear_extrusion_brace' }),
    part('occ_nut_f1', 'TR8x8 Nut', ['_Bed:1', '_Front_nut_assembly:1', 'TR8x8 Nut:1']),
    part('occ_nut_f2', 'TR8x8 Nut', ['_Bed:1', '_Front_nut_assembly:2', 'TR8x8 Nut:1']),
  ];
  const separateParts = [{ container: ' _Rear_nut_assembly ', component: 'TR8x8 Nut', name: ' TR8x8 Nut, rear ' }];
  const rules = bom.BomRules.fromDocument({ ...RULES.echo(), separateParts });
  const doc = bom.bomItemsDocument(parts, rules) as BomDoc;
  const rows = rowsByName(doc);
  assert.equal(rows['TR8x8 Nut']?.quantity, 2, 'the bought nuts');
  assert.equal(rows['TR8x8 Nut, rear']?.quantity, 1, 'the nut that comes with the stepper is a line of its own');
  assert.equal(rows['TR8x8 Nut, rear']?.componentId, 'cmp_tr8x8_nut@rear-nut-assembly', 'an identity of its own, so the two lines never fold');
  assert.equal(rows['M5x8 BHCS']?.quantity, 2, 'the screw beside it in the same container still counts with its kind');
  assert.equal(doc.occurrences.occ_nut_rear?.item, 'cmp_tr8x8_nut@rear-nut-assembly', 'the stage tracker follows the rear nut to its own line');
  assert.equal(doc.occurrences.occ_nut_f1?.item, 'cmp_tr8x8_nut');
  assert.deepEqual(rules.echo().separateParts, [{ container: '_Rear_nut_assembly', component: 'TR8x8 Nut', name: 'TR8x8 Nut, rear' }]);
  assert.deepEqual(bom.BomRules.fromDocument(rules.echo()).echo(), rules.echo(), 'the echo reads back as the same rules');
  assert.equal(RULES.echo().separateParts, undefined, 'no rule, no echo');
  const entry = { container: '_Box', component: 'Nut', name: 'Nut, boxed' };
  for (const invalid of ['x', [{ ...entry, name: '' }], [{ ...entry, container: 1 }], [{ container: '_Box', name: 'Nut' }], ['_Box'], [entry, { ...entry, name: 'Again' }]]) {
    assertRejects({ separateParts: invalid }, `separateParts ${JSON.stringify(invalid)}`);
  }
});

test('the ignore list works by component and by artefact instance name', () => {
  const doc = bom.bomItemsDocument(fixtureParts(), RULES) as BomDoc;
  const names = new Set(Object.keys(rowsByName(doc)));
  for (const name of ['HFSB5-2020-500', '=>[0:1:1:1739]', 'MGN12_rail_300mm']) assert.ok(!names.has(name));
  assert.ok(!('occ_ign1' in doc.occurrences) && !('occ_ign2' in doc.occurrences));
  const without = bom.bomItemsDocument(fixtureParts(), new bom.BomRules()) as BomDoc;
  assert.ok('HFSB5-2020-500' in rowsByName(without), 'without the rule the plain extrusion would be an item');
});

test('an alias merges the two CAD names under the catalog name', () => {
  const doc = bom.bomItemsDocument(fixtureParts(), RULES) as BomDoc;
  const rows = rowsByName(doc);
  assert.ok(!('M5x0.5mm shim' in rows));
  assert.equal(rows['Shim 0.5mm']?.quantity, 2);
  assert.equal(rows['Shim 0.5mm']?.componentId, 'cmp_shim05');
  assert.deepEqual(doc.rules, { version: 1, ignoreComponents: ['=>[0:1:1:1739]', 'HFSB5-2020-500'], aliases: { 'M5x0.5mm shim': 'Shim 0.5mm' } });
  assert.ok(!('note' in doc.rules), 'the echo carries the rules, never the note');
});

test('the rules file is read beside the manifest and validated', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-bom-rules-'));
  try {
    const manifestPath = path.join(root, 'manifest.json');
    fs.writeFileSync(manifestPath, '{}');
    assert.ok(bom.loadRules(manifestPath).isEmpty());
    fs.writeFileSync(path.join(root, bom.RULES_FILE), JSON.stringify({ version: 1, ignoreComponents: ['X'], aliases: { a: 'b' } }));
    const rules = bom.loadRules(manifestPath);
    assert.deepEqual(rules.ignoreComponents, new Set(['X']));
    assert.deepEqual(rules.aliases, { a: 'b' });
    for (const bad of [{ ignoreComponents: 'X' }, { aliases: ['a'] }, { version: 0 }, [1]]) assertRejects(bad, `rules ${JSON.stringify(bad)}`);
    const echoed = bom.rulesFromBomDocument({ schemaVersion: 2, data: [], occurrences: {}, rules: rules.echo() });
    assert.deepEqual(echoed.echo(), rules.echo(), 'a bundle without the rules file recovers the rules from the echo');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the same display name folds into one line', () => {
  // A plain component and its export copy share a name and count as one part until the CAD is cleaned up.
  const parts = [
    { occId: 'occ_a1', comp: 'F695 flanged bearing', name: 'F695 flanged bearing:1', componentId: 'cmp_a', geomId: 'geo_a', rel: ['_Mount:1', 'F695 flanged bearing:1'] },
    { occId: 'occ_a2', comp: 'F695 flanged bearing', name: 'F695 flanged bearing:2', componentId: 'cmp_a', geomId: 'geo_a', rel: ['_Mount:1', 'F695 flanged bearing:2'] },
    { occId: 'occ_b1', comp: 'F695 flanged bearing__geo_1234abcd', name: 'F695 flanged bearing__geo_1234abcd:1', componentId: 'cmp_b', geomId: 'geo_b',
      rel: ['_Mount:2', 'F695 flanged bearing__geo_1234abcd:1'] },
  ];
  const doc = bom.bomItemsDocument(parts, RULES) as BomDoc;
  const rows = doc.data.filter(row => row.name === 'F695 flanged bearing');
  assert.equal(rows.length, 1, 'one display name, one line');
  assert.equal(rows[0]?.quantity, 3);
  assert.equal(rows[0]?.componentId, 'cmp_a');
  assert.deepEqual(rows[0]?.mergedFrom, ['cmp_b']);
  assert.equal(must(doc.occurrences.occ_b1, 'the occ_b1 entry').item, 'cmp_a', "the copy's occurrences follow the survivor");
  assert.ok(doc.data.every(row => row.componentId !== 'cmp_b'));
});

test('category rules resolve per build path', () => {
  const rules = bom.BomRules.fromDocument({
    version: 2,
    categories: {
      default: 'self-sourced',
      order: ['kit', 'printed', 'reused', 'self-sourced'],
      rules: [
        { cat: 'kit', namePattern: '^V29-' },
        { cat: 'kit', material: 'M', names: ['M5x10 LP SHCS'] },
        { cat: 'printed', names: ['Printed_spacer'] },
        { cat: 'reused', names: ['M5x10 LP SHCS', 'F695 flanged bearing'] },
      ],
    },
  });
  const categories = rules.categories;
  // A rule bound to a build path only fires there. The first match wins otherwise.
  assert.equal(categories.categoryFor('M5x10 LP SHCS', 'M'), 'kit');
  assert.equal(categories.categoryFor('M5x10 LP SHCS', 'P'), 'reused');
  assert.equal(categories.categoryFor('M5x10 LP SHCS'), 'reused');
  assert.equal(categories.categoryFor('V29-FLA', 'P'), 'kit', 'an unbound rule fires on every path');
  assert.equal(categories.categoryFor('Nothing claims this'), 'self-sourced');
  // The row carries its fallback plus only the paths that answer differently.
  assert.deepEqual(categories.categoriesFor('M5x10 LP SHCS'), { '*': 'reused', M: 'kit' });
  assert.deepEqual(categories.categoriesFor('Printed_spacer'), { '*': 'printed' });
  assert.equal((rules.echo().categories as Dict).default, 'self-sourced');
  assert.deepEqual(bom.uncategorisedRows(bom.bomItemsDocument([part('occ_c1', 'Printed_spacer', ['_A:1', 'Printed_spacer:1'])], rules)), []);
  assert.deepEqual(bom.uncategorisedRows({ data: [{ name: 'Missing', categories: {} }], rules: rules.echo() }), ['Missing']);
});

test('category rules reject a broken document', () => {
  const cases: [unknown, string][] = [
    [{ order: ['kit'], rules: [] }, 'no default'],
    [{ default: 'self-sourced', order: ['kit'], rules: [{ cat: 'kit' }] }, 'a rule with no test'],
    [{ default: 'self-sourced', order: ['kit'], rules: [{ names: ['x'] }] }, 'a rule with no cat'],
    [{ default: 'self-sourced', order: ['kit'], rules: [{ cat: 'kit', namePattern: '(' }] }, 'a bad regex'],
    [{ default: 'self-sourced', order: ['printed'], rules: [{ cat: 'kit', names: ['x'] }] }, 'a category missing from order'],
  ];
  for (const [broken, why] of cases) assertRejects(broken, why, doc => bom.CategoryRules.fromDocument(doc));
});

test('supplies are read, validated and echoed', () => {
  // BELT IS THE ONE PART THE CAD CANNOT CARRY.
  const rules = bom.BomRules.fromDocument({
    version: bom.RULES_VERSION,
    supplies: [{
      name: 'GT2 belt, 9/10 mm', category: 'self-sourced', unit: 'm',
      quantityFrom: 'beltLength', note: '3 m for a 250 mm bed.',
      when: { belt: ['9', '6'] },
    }],
  });
  assert.deepEqual(rules.supplies.map(item => item.name), ['GT2 belt, 9/10 mm']);
  assert.deepEqual(rules.supplies[0]?.when, { belt: ['6', '9'] }, 'codes are sorted, so the echo is deterministic');
  assert.deepEqual(rules.echo().supplies, [{
    name: 'GT2 belt, 9/10 mm', category: 'self-sourced', when: { belt: ['6', '9'] },
    unit: 'm', quantityFrom: 'beltLength', note: '3 m for a 250 mm bed.',
  }], 'the echo carries the row whole');
  const cases: [Dict, string][] = [
    [{ supplies: {} }, 'supplies must be a list'],
    [{ supplies: [{ category: 'self-sourced' }] }, 'a supply without a name is not a row'],
    [{ supplies: [{ name: 'Belt' }] }, 'a supply without a category has nowhere to be listed'],
    [{ supplies: [{ name: 'Belt', category: 'c', when: { belt: [] } }] }, 'an empty code list matches nothing'],
    [{ supplies: [{ name: 'Belt', category: 'c' }, { name: 'Belt', category: 'd' }] }, 'two rows, one name'],
  ];
  for (const [broken, why] of cases) assertRejects({ version: bom.RULES_VERSION, ...broken }, why);
});

test('a refinement splits printed parts by material', () => {
  const rules = bom.CategoryRules.fromDocument({
    default: 'self-sourced',
    order: ['FDM printed', 'SLM printed', 'self-sourced'],
    rules: [
      { cat: 'FDM printed', names: ['Joint_abs', 'Joint_metal'] },
      { cat: 'SLM printed', refines: 'FDM printed', appearance: '^aluminum' },
    ],
  });
  const appearances = { Joint_abs: 'ABS (Black)', Joint_metal: 'Aluminum - Satin', Extrusion: 'Aluminum - Bead Blasted' };
  assert.equal(rules.categoryFor('Joint_metal'), 'FDM printed', 'unresolved, the appearance test names nothing');
  const resolved = rules.resolveAppearances(appearances);
  assert.equal(resolved.categoryFor('Joint_abs'), 'FDM printed');
  assert.equal(resolved.categoryFor('Joint_metal'), 'SLM printed');
  assert.equal(resolved.categoryFor('Extrusion'), 'self-sourced', 'a refinement never reaches a part its category does not give');
  const refinement = must(resolved.rules.find(rule => rule.refines), 'the refinement rule');
  assert.deepEqual(refinement.names, new Set(['Joint_metal']), 'the echo lists only parts the refinement can change');
  const echoed = bom.CategoryRules.fromDocument(resolved.echo());
  for (const name of Object.keys(appearances)) assert.equal(echoed.categoryFor(name), resolved.categoryFor(name));
  for (const broken of [{ cat: 'SLM printed', appearance: '^aluminum' }, { cat: 'SLM printed', refines: 'Nobody gives this', appearance: '^aluminum' }]) {
    assertRejects({ default: 'self-sourced', order: ['SLM printed', 'self-sourced'], rules: [broken] }, JSON.stringify(broken), doc => bom.CategoryRules.fromDocument(doc));
  }
});

test('a refinement never gives the components it excepts', () => {
  // A printed part can wear a metal appearance and still be FDM printed.
  const rules = bom.CategoryRules.fromDocument({
    default: 'self-sourced',
    order: ['FDM printed', 'SLM printed', 'self-sourced'],
    rules: [
      { cat: 'FDM printed', names: ['Joint_metal', 'Bracket_steel'] },
      { cat: 'SLM printed', refines: 'FDM printed', appearance: '^(aluminum|steel)', exceptNames: ['Bracket_steel'] },
    ],
  });
  const resolved = rules.resolveAppearances({ Joint_metal: 'Aluminum - Satin', Bracket_steel: 'Steel - Satin' });
  assert.equal(resolved.categoryFor('Joint_metal'), 'SLM printed');
  assert.equal(resolved.categoryFor('Bracket_steel'), 'FDM printed', 'the exception holds against the appearance test');
  const refinement = must(resolved.rules.find(rule => rule.refines), 'the refinement rule');
  assert.ok(!refinement.names.has('Bracket_steel'), 'the echo never lists an excepted component');
  assert.equal(bom.CategoryRules.fromDocument(resolved.echo()).categoryFor('Bracket_steel'), 'FDM printed');
  assertRejects({ default: 'self-sourced', order: ['self-sourced'], rules: [{ cat: 'self-sourced', names: ['x'], exceptNames: 'x' }] },
    'a non-list exceptNames', doc => bom.CategoryRules.fromDocument(doc));
});

test('sized rules survive BomRules parsing, echo, and derived BOM generation', () => {
  const sized = { at: { build_x: 250 }, supplies: { 'Foam tape': { roundUpM: 1 } } };
  const rules = bom.BomRules.fromDocument({ sized });
  assert.equal(rules.isEmpty(), false);
  assert.deepEqual(rules.echo().sized, sized);
  const generated = bom.bomItemsDocument(fixtureParts(), rules) as { rules?: { sized?: unknown } };
  assert.deepEqual(generated.rules?.sized, sized);
  assertRejects({ sized: [] }, 'sized must be an object');
  const fromStorage = bom.BomRules.fromDocument(parse('{"version":2,"sized":{"at":{"build_x":250},"lengths":{"strip":{"mm":712.8,"per":{"build_x":1.0,"build_z":2.0},"supply":"Foam tape"}}}}'));
  const wire = JSON.parse(JSON.stringify(bom.bomItemsDocument(fixtureParts(), fromStorage))) as { rules?: { sized?: { lengths?: { strip?: { per?: Record<string, unknown> } } } } };
  assert.deepEqual(wire.rules?.sized?.lengths?.strip?.per, { build_x: 1, build_z: 2 });
});
