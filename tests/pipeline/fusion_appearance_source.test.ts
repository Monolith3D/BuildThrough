// Fusion appearance normalization.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as source from '../../pipeline/fusion_appearance_source.ts';
import { dumps, parse, plain } from '../../server/storage_json.ts';

type Dict = Record<string, unknown>;

function sidecar(): Dict {
  return {
    schema: 1,
    materials: {
      'Steel - Satin': {
        name: 'Steel - Satin',
        pbr: source.pbrFromProperties([
          { id: 'interior_model', value: 1 },
          { id: 'metal_f0', value: [160, 160, 160, 255] },
          { id: 'metal_f0_colorspace', value: 'colorspace_sRGB_gamma24' },
          { id: 'surface_roughness', value: 0.3 },
        ]),
      },
    },
    aliases: { 'steel-satin-2': 'Steel - Satin' },
  };
}

test('load, resolve and colors', () => {
  assert.equal(source.loadSource(null), null);
  assert.equal(source.loadSource({}), null);
  assert.equal(source.loadSource(path.join(os.tmpdir(), 'no-such-appearance-sidecar.json')), null);
  assert.throws(() => source.loadSource({ schema: 2, materials: {} }), /invalid Fusion appearance sidecar/);
  const compiled = sidecar();
  assert.equal(source.resolveName('Steel_-_Satin_2', compiled), 'Steel - Satin');
  assert.equal(source.resolveName('Brass_-_Polished', null), 'Brass - Polished');
  assert.equal(source.pbrForName('Brass', compiled), null);
  const steelPbr = plain(source.pbrForName('Steel_-_Satin_2', compiled)) as { baseColorFactor: number[]; metallicFactor: number; roughnessFactor: number } | null;
  assert.ok(steelPbr && steelPbr.metallicFactor === 1.0);
  assert.equal(steelPbr.roughnessFactor, 0.3);
  const colors = source.materialColors(compiled);
  assert.deepEqual(Object.keys(colors), ['Steel - Satin']);
  assert.equal(colors['Steel - Satin']?.length, 3);
});

test('write_source writes the sidecar atomically with LF', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-appearance-'));
  try {
    const target = path.join(root, 'nested', 'appearances.json');
    const compiled = sidecar();
    source.writeSource(target, compiled);
    const text = fs.readFileSync(target, 'utf-8');
    assert.ok(text.endsWith('}\n') && !text.includes('\r'));
    assert.deepEqual(parse(text), parse(dumps(compiled)));
    assert.ok(!fs.existsSync(target + '.tmp'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('every appearance model gives its own colour, and a texture-only one says it has none', () => {
  const pbr = (properties: { id: string; value: unknown }[]): Dict => plain(source.pbrFromProperties(properties));
  // The older Generic model has no interior_model: its diffuse colour, linear, and its metal flag and gloss.
  const generic = pbr([
    { id: 'generic_diffuse', value: { red: 245, green: 245, blue: 246 } },
    { id: 'generic_diffuse_colorspace', value: 'generic_colorspace_linear' },
    { id: 'generic_is_metal', value: true },
    { id: 'generic_glossiness', value: 0.9 },
  ]);
  assert.deepEqual((generic['baseColorFactor'] as number[]).map(v => Math.round(v * 100) / 100), [0.96, 0.96, 0.96, 1]);
  assert.equal(generic['metallicFactor'], 1);
  assert.ok(Math.abs((generic['roughnessFactor'] as number) - 0.1) < 1e-9);
  assert.equal(generic['colorFrom'], 'generic_diffuse');
  // A glass is its transmitted colour, see-through and blended.
  const glass = pbr([{ id: 'interior_model', value: 3 }, { id: 'transparent_color', value: { red: 190, green: 190, blue: 190 } }]);
  assert.ok((glass['baseColorFactor'] as number[])[3] as number < 1);
  assert.equal(glass['alphaMode'], 'BLEND');
  assert.equal(pbr([
    { id: 'interior_model', value: 1 },
    { id: 'metal_f0', value: [200, 200, 200] },
    { id: 'surface_roughness', value: 0.2 },
  ])['alphaMode'], undefined);
  // An opaque appearance whose colour is a texture map has no colour to read.
  assert.equal(pbr([{ id: 'interior_model', value: 0 }, { id: 'opaque_albedo', value: null }])['colorFrom'], null);
});
