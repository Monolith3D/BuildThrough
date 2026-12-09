import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upgradePrinterCode } from './printer-config.js';
import { dimensionTail } from './dimensions.js';
import { configCode, parseConfigCode } from './build-lanes.js';
import { must } from './checked.js';
import type { MatrixDocument } from './matrix-document.js';
import { frameTree, withHost } from './frame-tree.support.ts';

const full = withHost(frameTree());

test('saved printer addresses with door=N open with Doors off once None leaves the Doors tab', () => {
  const pinned: MatrixDocument = {
    ...full,
    axes: [
      ...full.axes.map(axis => axis.id === 'door' ? { ...axis, values: axis.values.filter(v => v.code !== 'N') } : axis),
      { id: 'with_doors', label: 'Doors', values: [{ code: 'Y', default: true }, { code: 'N' }] },
    ],
    codeOrder: [...(full.codeOrder ?? []), 'with_doors'],
  };
  const legacyUpgraded = upgradePrinterCode(pinned, 'FL-44-M-N-15-M-5-2-T-F-350-300-400-0');
  const legacyParsed = must(parseConfigCode(pinned, legacyUpgraded), 'legacy door=N code');
  assert.equal(legacyParsed.door, 'E');
  assert.equal(legacyParsed.with_doors, 'N');
  assert.deepEqual(dimensionTail(pinned, legacyUpgraded), ['350', '300', '400', '0']);

  const defaults = Object.fromEntries(pinned.axes.map(a => [a.id, must(a.values.find(v => v.default) || a.values[0], a.id).code]));
  const baseCode = configCode(pinned, defaults).split('-');
  const doorAt = (pinned.codeOrder ?? []).indexOf('door');
  baseCode[doorAt] = 'N';
  const savedWithDoorNone = [...baseCode, '300', '300', '300'].join('-');
  const migrated = upgradePrinterCode(pinned, savedWithDoorNone);
  const parsed = must(parseConfigCode(pinned, migrated), 'full door=N code');
  assert.equal(parsed.door, 'E');
  assert.equal(parsed.with_doors, 'N');
  assert.deepEqual(dimensionTail(pinned, migrated), ['300', '300', '300']);
});
