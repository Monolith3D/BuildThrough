import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BuildMatrix, MatrixDimension } from '../core/build-lanes.ts';
import type { Matrix16 } from '../core/matrix.ts';
import { recipeShapes, SIZE_SHAPES_FILE, sizedBox, sizedScene, sizeRecipeProblems, type SizeRecipe } from '../core/size-recipe.ts';
import type { Sizer } from '../core/sizing.ts';
import { must } from '../server/checked.ts';
import { runCli } from '../server/cli_args.ts';
import { InputError } from '../server/errors.ts';
import { gltfNodeMatrix, readGlbChunks } from '../server/glb.ts';
import { boxOf, boxSize, rowsOf, transformBox, type Box, type Vec3 } from '../server/joins/vec.ts';
import { compareCodePoints, manifestParts } from '../server/json_value.ts';
import { ensureNodePluginsLoaded } from '../server/plugin_runtime.ts';
import { takePluginsOption } from '../server/plugins.ts';
import { folderName, type ProjectFileKind } from '../server/project_files.ts';
import { sani } from '../server/text.ts';
import { quantizeFile } from './quantize_glb.ts';

interface Model { nodes: { name: string; mesh?: number }[]; meshes: { primitives: { attributes: { POSITION: number } }[] }[]; accessors: Box[] }
function bodiesOf(file: string): (name: string) => Box[] {
  const { nodes, meshes, accessors } = JSON.parse(new TextDecoder().decode(readGlbChunks(fs.readFileSync(file)).json)) as Model;
  return name => nodes.filter(node => node.mesh !== undefined && node.name.replace(/--\d+$/, '') === name)
    .flatMap(node => must(meshes[node.mesh as number], node.name).primitives.map(({ attributes }) => transformBox(gltfNodeMatrix({ ...node }), must(accessors[attributes.POSITION], node.name))));
}
const everyValue = ({ min, max, step, snap }: MatrixDimension): number[] => Array.from({ length: Math.floor((max - min) / (snap ? step : 1)) + 1 }, (_, n) => min + n * (snap ? step : 1));

function recipeShapeProblems(recipe: SizeRecipe, shapes: (name: string) => Box[], file: (kind: ProjectFileKind) => string, read: (kind: ProjectFileKind) => unknown): string[] {
  const library = bodiesOf(file('meshLibrary')), parts = new Map(manifestParts(read('manifest')).map(part => [part.occId, part])), { dimensions = [] } = read('decisionTree') as BuildMatrix;
  return Object.entries(recipe.parts).flatMap(([family, rules]) => Object.entries(rules).flatMap(([id, { shape }]) => {
    if (!shape) return [];
    const { size } = must(recipe.families[family], family), part = must(parts.get(id), id), comp = String(part.comp), at = rowsOf(part.m as Matrix16), own = library(sani(comp));
    const dimension = must(dimensions.find(own => own.id === shape.dim), shape.dim);
    if (dimension.bounds?.length) return [`${comp}: ${shape.dim} has bounds for single options, and shapes are checked against one range`];
    return everyValue(dimension).flatMap(value => {
      const sized = sizedScene(recipe, { [recipe.axis]: family }, { ...size, [shape.dim]: value })?.part(id), made = shapes(sized?.shape ?? ''), where = `${comp} at ${shape.dim} ${value}`;
      if (!sized || value === size[shape.dim]) return [];
      if (!made.length) return [`${where} has no shape`];
      const wanted = boxSize(sizedBox(sized, transformBox(at, boxOf(own)))), drawn: Vec3 = boxSize(transformBox(at, boxOf(made)));
      return made.length !== own.length || wanted.some((mm, i) => Math.abs(mm - (drawn[i] as number)) > 0.05) ? [`${where} is ${wanted.join(' x ')} mm in ${own.length}, ${String(sized.shape)} is ${drawn.join(' x ')} mm in ${made.length}`] : [];
    });
  }));
}

export type ShapeSizer = Pick<Sizer, 'calculatesShapes' | 'shapes' | 'problems'>;

export function sizeShapeProblems(folder: string, sizesFile = folderName('sizeRecipe'), sizer: ShapeSizer | null = null): string[] {
  const file = (kind: ProjectFileKind): string => path.join(folder, folderName(kind)), read = (kind: ProjectFileKind): unknown => JSON.parse(fs.readFileSync(file(kind), 'utf8'));
  if (sizesFile !== folderName('sizeRecipe')) {
    if (!sizer) return fs.existsSync(file('sizeShapes')) ? [`${SIZE_SHAPES_FILE} cannot be checked: no sizer is registered for ${sizesFile}`] : [];
    if (!sizer.shapes) return [];
    const target = path.join(folder, sizesFile);
    if (!fs.existsSync(target)) return [`${sizesFile} is missing`];
    const doc: unknown = JSON.parse(fs.readFileSync(target, 'utf8')), issues = sizer.problems(doc);
    if (issues.length) return issues.map(issue => `${sizesFile}: ${issue}`);
    const wanted = new Set(sizer.shapes(doc));
    if (!wanted.size) return [];
    if (!fs.existsSync(file('sizeShapes'))) return [`${SIZE_SHAPES_FILE} is missing`];
    const shapes = bodiesOf(file('sizeShapes'));
    if (sizer.calculatesShapes || sizeRecipeProblems(doc).length) {
      return [...wanted].filter(name => !shapes(name).length).map(name => `${SIZE_SHAPES_FILE} has no shape ${name}`);
    }
    return recipeShapeProblems(doc as SizeRecipe, shapes, file, read);
  }
  const recipe = fs.existsSync(file('sizeRecipe')) ? read('sizeRecipe') as SizeRecipe : null;
  if (!recipe || !recipeShapes(recipe).size) return [];
  if (!fs.existsSync(file('sizeShapes'))) return [`${SIZE_SHAPES_FILE} is missing`];
  return recipeShapeProblems(recipe, bodiesOf(file('sizeShapes')), file, read);
}

function projectSizesFile(folder: string): string | null {
  const doc = path.join(path.dirname(path.resolve(folder)), 'project.json');
  if (!fs.existsSync(doc)) return null;
  const parsed = JSON.parse(fs.readFileSync(doc, 'utf8')) as { registry?: { sizes?: unknown } };
  return typeof parsed?.registry?.sizes === 'string' && parsed.registry.sizes ? parsed.registry.sizes : null;
}

export async function main(argv: string[]): Promise<number> {
  const [steps, folder] = takePluginsOption(argv);
  if (!steps || !folder) throw new InputError('usage: node pipeline/size_shapes.ts [--plugins <dir>] <folder with one STEP file per shape, named like the shape> <model folder of the project>');
  const { buildGeometry } = await import('./build_studio_assets.ts'), { importStep } = await import('./step_obj_import.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'size-shapes-')), shapes: Record<string, string> = {};
  for (const file of fs.readdirSync(steps).filter(name => /\.(step|stp)$/i.test(name)).sort(compareCodePoints)) {
    const { name } = path.parse(file), work = path.join(root, 'components', name);
    await importStep(path.join(steps, file), work);
    const parts = Object.values(JSON.parse(fs.readFileSync(path.join(work, 'comp_obj_map.json'), 'utf8')) as Record<string, string>);
    if (parts.length !== 1) throw new InputError(`${file} holds ${parts.length} parts, and a shape is one part`);
    shapes[name] = `${name}/components/${String(parts[0])}`;
  }
  const { output } = buildGeometry(shapes, null, { root, log: () => undefined });
  quantizeFile(output);
  fs.copyFileSync(output, path.join(folder, SIZE_SHAPES_FILE));
  fs.rmSync(root, { recursive: true });
  const sizesFile = projectSizesFile(folder) ?? folderName('sizeRecipe');
  let problems: string[];
  if (sizesFile !== folderName('sizeRecipe')) {
    await ensureNodePluginsLoaded();
    const sizer = fs.existsSync(new URL('../core/sizing.js', import.meta.url)) ? (await import('../core/sizing.js')).sizerFor(sizesFile) : null;
    problems = sizeShapeProblems(folder, sizesFile, sizer);
  } else if (!fs.existsSync(path.join(folder, sizesFile))) {
    problems = [`${SIZE_SHAPES_FILE} was not checked: ${sizesFile} is missing`];
  } else {
    problems = sizeShapeProblems(folder, sizesFile);
  }
  process.stdout.write([`${Object.keys(shapes).length} shapes in ${SIZE_SHAPES_FILE}`, ...problems].join('\n') + '\n');
  return problems.length ? 1 : 0;
}

runCli(import.meta.url, main);
