// Project material integrity: capture material checks on fixtures.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalMaterialKey } from '../../pipeline/normalize_materials.ts';
const materialId = (value: unknown): string => { const key = canonicalMaterialKey(value); return key ? `n:${key}` : ''; };
import { at, must, numAt } from '../../server/checked.ts';
import { numberValueOf } from '../../server/json_value.ts';

type Dict = Record<string, unknown>;

class IntegrityError extends Error {}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new IntegrityError(message);
}

// pbr is undefined only for a drawn group whose geometry has no material. Its
// appearance is null, so it never matches a source group and is never compared.
interface MaterialGroup { triangles: number; bounds: [number[], number[]]; appearance: unknown; pbr: Dict | undefined }

function close(a: unknown, b: unknown, atol: number): boolean {
  // The capture's values keep Python's float typing (JsonFloat boxes), so read them as numbers.
  const left = (Array.isArray(a) ? a : [a]).map(value => numberValueOf(value)), right = (Array.isArray(b) ? b : [b]).map(value => numberValueOf(value));
  return left.length === right.length && left.every((value, index) => Math.abs(value - numAt(right, index)) <= atol);
}

/**
 * Match source bodies to installed groups, independently of export slot order.
 * Names and PBR must accompany the matched body, not merely occur somewhere in
 * the component.
 */
export function checkCaptureGroups(component: string, expected: MaterialGroup[], actual: MaterialGroup[]): void {
  check(expected.length > 0, `${component}: empty capture material coverage`);
  const remaining = [...actual];
  const defaults: [string, unknown][] = [['baseColorFactor', [1, 1, 1, 1]], ['metallicFactor', 1], ['roughnessFactor', 1]];
  for (const source of expected) {
    const matches = remaining.map((drawn, index) => ({ drawn, index })).filter(({ drawn }) =>
      drawn.triangles === source.triangles
      && close([...drawn.bounds[0], ...drawn.bounds[1]], [...source.bounds[0], ...source.bounds[1]], 0.02)
      && drawn.appearance === source.appearance
      // baseColorFactor goes through a byte in the writer: half a byte is allowed.
      && defaults.every(([key, fallback]) => close(must(drawn.pbr, 'the drawn PBR')[key] ?? fallback, must(source.pbr, 'the source PBR')[key] ?? fallback, key === 'baseColorFactor' ? 0.5 / 255 + 1e-8 : 1e-8)));
    check(matches.length > 0, `${component}: missing or changed capture material group ${String(source.appearance)}`);
    remaining.splice(at(matches, 0).index, 1);
  }
  check(!remaining.length, `${component}: extra installed material groups`);
}

export function checkCaptureBinding(appearance: string, target: string | null, bindings: Record<string, string>, globalMaterials: Dict): void {
  if (target === null) return; // Unbound Fusion appearances retain their source PBR values.
  check(target in globalMaterials, `${appearance}: unknown capture material ${target}`);
  const source = materialId(appearance);
  const resolved = bindings[source] ?? source;
  check(resolved === target, `${appearance}: capture material ${target} resolves to ${resolved}`);
}

function fixtureGroups(): (MaterialGroup & { pbr: Dict })[] {
  return ([[0, 'Steel'], [4, 'Rubber']] as const).map(([offset, appearance]) => ({
    triangles: 12, bounds: [[offset, 0, 0], [offset + 1, 1, 1]], appearance,
    pbr: { baseColorFactor: [0.0244, 0.0171, 0.0128, 1], metallicFactor: 1, roughnessFactor: 0.24 },
  }));
}

test('capture groups accept slot reordering and export precision', () => {
  const expected = fixtureGroups();
  const actual = structuredClone(expected).reverse();
  for (const group of actual) {
    group.bounds = [group.bounds[0].map(value => value + 0.001), group.bounds[1].map(value => value + 0.001)];
    group.pbr.baseColorFactor = (group.pbr.baseColorFactor as number[]).map(value => Math.round(value * 255) / 255);
  }
  checkCaptureGroups('fixture', expected, actual);
});

for (const corruption of ['swap', 'color', 'roughness', 'metallic', 'bounds', 'triangles', 'missing', 'extra']) {
  test(`capture groups refuse corruption: ${corruption}`, () => {
    const expected = fixtureGroups();
    const actual = structuredClone(expected);
    const first = at(actual, 0), second = at(actual, 1);
    if (corruption === 'swap') [first.appearance, second.appearance] = [second.appearance, first.appearance];
    else if (corruption === 'color') first.pbr.baseColorFactor = [0.04, 0.0171, 0.0128, 1];
    else if (corruption === 'roughness') first.pbr.roughnessFactor = 0.6;
    else if (corruption === 'metallic') first.pbr.metallicFactor = 0.6;
    else if (corruption === 'bounds') first.bounds = [first.bounds[0].map(value => value + 0.03), first.bounds[1].map(value => value + 0.03)];
    else if (corruption === 'triangles') first.triangles += 1;
    else if (corruption === 'missing') actual.pop();
    else actual.push(structuredClone(first));
    assert.throws(() => checkCaptureGroups('fixture', expected, actual), (error: unknown) => error instanceof IntegrityError && /material group/.test(error.message));
  });
}

test('capture bindings allow direct ids and require alias coverage', () => {
  checkCaptureBinding('Steel', 'n:steel', {}, { 'n:steel': {} });
  checkCaptureBinding('Old Steel', 'n:steel', { 'n:old-steel': 'n:steel' }, { 'n:steel': {} });
  checkCaptureBinding('Source Only', null, {}, {});
  for (const [bindings, materials] of [[{}, { 'n:steel': {} }], [{ 'n:old-steel': 'n:rubber' }, { 'n:steel': {}, 'n:rubber': {} }], [{ 'n:old-steel': 'n:steel' }, {}]] as [Record<string, string>, Dict][]) {
    assert.throws(() => checkCaptureBinding('Old Steel', 'n:steel', bindings, materials), (error: unknown) => error instanceof IntegrityError && /capture material/.test(error.message));
  }
});
