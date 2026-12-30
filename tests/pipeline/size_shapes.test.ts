// The library of shapes a project draws at its other sizes: made from one STEP file per shape, and refused when a size has none or a wrong one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { registerSizer, sizerFor } from '../../core/sizing.js';
import { main, sizeShapeProblems } from '../../pipeline/size_shapes.ts';
import { smallModel } from '../small_model.ts';
import { kernelSkip, writeAssemblyStep } from './step_kernel.support.ts';

test('every size of a part gets its shape from a STEP file, and a missing or wrong one is named', { skip: kernelSkip() }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'size-shapes-test-')), steps = path.join(root, 'steps'), model = path.join(root, 'model');
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const lines: string[] = [];
  t.mock.method(process.stdout, 'write', (chunk: string) => { lines.push(chunk); return true; });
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
  fs.rmSync(path.join(steps, 'pair.step'));
  const custom = path.join(root, 'custom'), customModel = path.join(custom, 'model');
  fs.mkdirSync(customModel, { recursive: true });
  registerSizer({ file: 'cli_calc.json', onPages: true, calculatesShapes: true, shapes: doc => (doc as { shapes: string[] }).shapes, problems: () => [], at: () => null });
  fs.writeFileSync(path.join(custom, 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: 'demo', registry: { label: 'Demo', sizes: 'cli_calc.json' }, settings: {} }));
  fs.writeFileSync(path.join(customModel, 'cli_calc.json'), JSON.stringify({ shapes: ['bar_200', 'bar_missing'] }));
  lines.length = 0;
  assert.equal(await main([steps, customModel]), 1, 'CLI checks with the custom sizing file and reports a missing base shape');
  assert.match(lines.join(''), /size_shapes\.glb has no shape bar_missing/);
  fs.writeFileSync(path.join(customModel, 'cli_calc.json'), JSON.stringify({ shapes: ['bar_200'] }));
  assert.equal(await main([steps, customModel]), 0, 'CLI passes when the declared base shape is present');
  fs.writeFileSync(path.join(custom, 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: 'demo', registry: { label: 'Demo', sizes: 'unregistered_cli.json' }, settings: {} }));
  lines.length = 0;
  assert.equal(await main([steps, customModel]), 1, 'CLI reports when no sizer is registered for the project sizing file');
  assert.match(lines.join(''), /no sizer is registered for unregistered_cli\.json/);
  fs.rmSync(path.join(custom, 'project.json'));
  lines.length = 0;
  assert.equal(await main([steps, customModel]), 1, 'CLI says plainly when no sizing file exists to check against');
  assert.match(lines.join(''), /size_shapes\.glb was not checked: size_recipe\.json is missing/);
  await assert.rejects(main([]), /usage/);
});

test('a sizer that calculates shapes checks only its base shapes, while the standard recipe still checks every size', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'calc-shapes-test-')), model = path.join(root, 'model');
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const write = (name: string, value: unknown) => { fs.mkdirSync(path.dirname(path.join(model, name)), { recursive: true }); fs.writeFileSync(path.join(model, name), JSON.stringify(value)); };
  const recipeDoc = {
    format: 'monolith-size-recipe-v1', axis: 'kind', families: { A: { tree: 'T', size: { length: 100 } } },
    stretch: { box: { A: { min: [0, 0, 0], max: [100, 20, 10] } }, hold: { x: 'min', y: 'min', z: 'min' }, grow: { x: { length: 1 } } },
    parts: { A: { bar: { x: ['min', 'max'], y: 'min', z: 'min', shape: { dim: 'length', at: [100, 110], of: ['bar_100', 'bar_110'] } } } },
  };
  write('manifest.json', { all: { parts: [{ occId: 'bar', comp: 'bar', m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }] } });
  write('decision_matrix.json', { axes: [], rows: [], dimensions: [{ id: 'length', min: 100, max: 110, step: 5, default: 100 }] });
  fs.writeFileSync(path.join(model, 'shared.glb'), smallModel(['bar']));
  fs.writeFileSync(path.join(model, 'size_shapes.glb'), smallModel(['bar_110']));
  write('size_recipe.json', recipeDoc);
  const standard = sizeShapeProblems(model);
  assert.ok(standard.includes('bar at length 101 has no shape') && standard.includes('bar at length 109 has no shape'), 'a standard recipe still fails for every missing millimetre');

  registerSizer({
    file: 'calculated.json', onPages: true, calculatesShapes: true,
    shapes: doc => (doc as { baseShapes?: string[] }).baseShapes ?? [],
    problems: doc => Array.isArray((doc as { baseShapes?: unknown }).baseShapes) ? [] : ['baseShapes must be a list'],
    at: () => null,
  });
  registerSizer({ file: 'procedural.json', onPages: false, problems: () => [], at: () => null });
  registerSizer({ file: 'fixed_custom.json', onPages: true, shapes: () => ['bar_110'], problems: () => [], at: () => null });

  assert.deepEqual(sizeShapeProblems(model, 'calculated.json', sizerFor('calculated.json')), ['calculated.json is missing']);
  write('calculated.json', { baseShapes: 'bad' });
  assert.deepEqual(sizeShapeProblems(model, 'calculated.json', sizerFor('calculated.json')), ['calculated.json: baseShapes must be a list']);
  write('calculated.json', { baseShapes: ['bar_110'] });
  assert.deepEqual(sizeShapeProblems(model, 'calculated.json', sizerFor('calculated.json')), [], 'calculated shapes pass with only the stored base shape');
  write('calculated.json', { baseShapes: ['bar_110', 'missing_base'] });
  assert.deepEqual(sizeShapeProblems(model, 'calculated.json', sizerFor('calculated.json')), ['size_shapes.glb has no shape missing_base']);
  write('calculated.json', { baseShapes: [] });
  assert.deepEqual(sizeShapeProblems(model, 'calculated.json', sizerFor('calculated.json')), []);
  write('fixed_custom.json', recipeDoc);
  assert.ok(sizeShapeProblems(model, 'fixed_custom.json', sizerFor('fixed_custom.json')).includes('bar at length 101 has no shape'), 'a custom sizer without calculated shapes still checks every size of a size recipe');
  assert.deepEqual(sizeShapeProblems(model, 'unregistered.json', null), ['size_shapes.glb cannot be checked: no sizer is registered for unregistered.json'], 'an unregistered sizer fails loudly when size_shapes.glb is present');
  assert.deepEqual(sizeShapeProblems(model, 'procedural.json', sizerFor('procedural.json')), [], 'a registered sizer that declares no shapes passes even when size_shapes.glb is present');
  fs.rmSync(path.join(model, 'size_shapes.glb'));
  write('calculated.json', { baseShapes: ['bar_110'] });
  assert.deepEqual(sizeShapeProblems(model, 'calculated.json', sizerFor('calculated.json')), ['size_shapes.glb is missing']);
  assert.deepEqual(sizeShapeProblems(model, 'unregistered.json', null), [], 'an unregistered sizer without size_shapes.glb passes');
  assert.deepEqual(sizeShapeProblems(model, 'procedural.json', sizerFor('procedural.json')), []);
});
