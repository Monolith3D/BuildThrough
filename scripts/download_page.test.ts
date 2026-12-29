import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredPage } from './download_page.ts';

test('download pages keep shop links and names for every length of a retained purchase', () => {
  const matrix = { axes: [], rows: [] };
  const bought = {
    Motor: { mm: 'length', name: 'Motor (A+) {mm} mm' },
    Shaft: { mm: 'length', name: 'Shaft {mm} mm' },
    Rail: { mm: 'length', name: 'Rail {mm} mm' },
  };
  const bom = { schemaVersion: 2, data: [{ name: 'Motor', componentId: 'm' }, { name: 'Shaft', componentId: 's' }],
    occurrences: { motor: { item: 'm' }, shaft: { item: 's' } }, rules: { sized: { at: { length: 300 }, bought } } };
  const kept = { 'Motor (A+) 300 mm': 'Short', 'Motor (A+) 350.5 mm': 'Long' };
  const names = { ...kept, 'Shaft 300 mm': 'Withheld', 'Rail 300 mm': 'Absent', 'Motor A 300 mm': 'Other',
    'Motor (A+) 300 mm copy': 'Suffix', 'Motor (A+) 3x4 mm': 'Invalid' };
  const ordering = Object.fromEntries(Object.keys(names).map(name => [name, { url: 'https://example.org/' + encodeURIComponent(name), file: 'motor.step', fileLabel: 'STEP' }]));
  const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix, bom, partNames: { names, callouts: names, ordering },
    withholding: { matrix, scene: {}, occurrences: new Set(['shaft']) } });
  assert.deepEqual(page.configure?.partNames, { names: kept, callouts: kept,
    ordering: Object.fromEntries(Object.keys(kept).map(name => [name, { url: 'https://example.org/' + encodeURIComponent(name) }])) });
});
