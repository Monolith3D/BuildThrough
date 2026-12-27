// The library of shapes a project draws at its other sizes: made from one STEP file per shape, and refused when a size has none or a wrong one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main, sizeShapeProblems } from '../../pipeline/size_shapes.ts';
import { kernelSkip, writeAssemblyStep } from './step_kernel.support.ts';

test('every size of a part gets its shape from a STEP file, and a missing or wrong one is named', { skip: kernelSkip() }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'size-shapes-test-')), steps = path.join(root, 'steps'), model = path.join(root, 'model');
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
  t.mock.method(process.stdout, 'write', () => true);
  const step = (folder: string, name: string, lengths: readonly number[]) => {
    fs.mkdirSync(folder, { recursive: true });
    const products = lengths.map((length, i) => ({ key: `part${i}`, id: `part${i}`, name: `part${i}`, size: [length, 20, 10] as [number, number, number] }));
    return writeAssemblyStep(path.join(folder, `${name}.step`), 'top', products, products.map(({ key }, i) => ({ product: key, name: key, at: [0, i * 30, 0] })));
  };
  const write = (name: string, value: unknown) => { fs.mkdirSync(path.dirname(path.join(model, name)), { recursive: true }); fs.writeFileSync(path.join(model, name), JSON.stringify(value)); };
  const recipe = (shape: unknown) => { write('size_recipe.json', { format: 'monolith-size-recipe-v1', axis: 'kind', families: { A: { tree: 'T', size: { length: 100 } } },
    stretch: { box: { A: { min: [0, 0, 0], max: [100, 20, 10] } }, hold: { x: 'min', y: 'min', z: 'min' }, grow: { x: { length: 1 } } },
    parts: { A: { bar: { x: ['min', 'max'], y: 'min', z: 'min', shape } } } }); };
  write('manifest.json', { all: { parts: [{ occId: 'bar', comp: 'bar', m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }] } });
  write('decision_matrix.json', { axes: [], rows: [], dimensions: [{ id: 'length', min: 100, max: 200, step: 50, default: 100, snap: true }] });
  recipe(undefined);
  await step(path.join(root, 'own'), 'bar', [100]);
  assert.equal(await main([path.join(root, 'own'), model]), 0);
  fs.renameSync(path.join(model, 'size_shapes.glb'), path.join(model, 'shared.glb'));
  recipe({ dim: 'length', at: [150, 200], of: ['bar_150', 'bar_200'] });
  assert.deepEqual(sizeShapeProblems(model), ['size_shapes.glb is missing']);
  await Promise.all([150, 200].map(length => step(steps, `bar_${length}`, [length])));
  assert.equal(await main([steps, model]), 0);
  recipe({ dim: 'length', at: [150], of: ['bar_200'] });
  assert.deepEqual(sizeShapeProblems(model).map(said => said.replace(/ x [^,]*?mm/g, ' mm')), ['bar at length 150 is 150 mm in 1, bar_200 is 200 mm in 1', 'bar at length 200 has no shape']);
  recipe({ dim: 'length', at: [150, 200], of: ['bar_150', 'bar_200'] });
  write('decision_matrix.json', { axes: [], rows: [], dimensions: [{ id: 'length', min: 100, max: 200, step: 50, default: 100, snap: true, bounds: [{ when: { kind: ['A'] }, min: 125 }] }] });
  assert.deepEqual(sizeShapeProblems(model), ['bar: length has bounds for single options, and shapes are checked against one range']);
  await step(steps, 'pair', [150, 150]);
  await assert.rejects(main([steps, model]), /pair\.step holds .* parts, and a shape is one part/);
  await assert.rejects(main([]), /usage/);
});
