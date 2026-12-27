import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BuildMatrix, MatrixDimension } from '../core/build-lanes.ts';
import { clampDimension, matrixDimensions } from '../core/dimensions.ts';
import { recipeShapes, SIZE_SHAPES_FILE, sizedBox, sizedScene, type SizeRecipe } from '../core/size-recipe.ts';
import { must } from '../server/checked.ts';
import { runCli } from '../server/cli_args.ts';
import { InputError } from '../server/errors.ts';
import { readGlb, type GlbScene } from '../server/glb.ts';
import { boxSize, transformBox, type Box, type Vec3 } from '../server/joins/vec.ts';
import type { Mat } from '../server/numeric.ts';
import { compareCodePoints, manifestParts } from '../server/json_value.ts';
import { folderName, type ProjectFileKind } from '../server/project_files.ts';
import { boundsOf, objectMesh } from '../server/studio_geometry_meshes.ts';
import { buildGeometry } from './build_studio_assets.ts';
import { effectiveMatrixMm } from './placement.ts';
import { quantizeFile } from './quantize_glb.ts';
import { importStep } from './step_obj_import.ts';

const everyValue = (dimension: MatrixDimension): number[] => [...new Set(Array.from({ length: dimension.max - dimension.min + 1 }, (_, n) => clampDimension(dimension, dimension.min + n)))];

export function sizeShapeProblems(folder: string): string[] {
  const file = (kind: ProjectFileKind): string => path.join(folder, folderName(kind)), read = (kind: ProjectFileKind): unknown => JSON.parse(fs.readFileSync(file(kind), 'utf8'));
  const recipe = fs.existsSync(file('sizeRecipe')) ? read('sizeRecipe') as SizeRecipe : null;
  if (!recipe || !recipeShapes(recipe).size) return [];
  if (!fs.existsSync(file('sizeShapes'))) return [`${SIZE_SHAPES_FILE} is missing`];
  const [library, shapes] = (['meshLibrary', 'sizeShapes'] as const).map(kind => readGlb(fs.readFileSync(file(kind)))) as [GlbScene, GlbScene];
  const parts = new Map(manifestParts(read('manifest')).map(part => [part.occId, part])), dimensions = matrixDimensions(read('decisionTree') as BuildMatrix);
  const seen = (scene: GlbScene, name: string, at: Mat): { box: Box; bodies: number } => {
    const [vertices, , nodes] = objectMesh(scene, `${name}.obj`), [min, max] = boundsOf(vertices) as [Vec3, Vec3];
    return { box: transformBox(at, { min, max }), bodies: nodes.length };
  };
  return Object.entries(recipe.parts).flatMap(([family, rules]) => Object.entries(rules).flatMap(([id, { shape }]) => {
    if (!shape) return [];
    const { size } = must(recipe.families[family], family), part = must(parts.get(id), id), at = effectiveMatrixMm(part), own = seen(library, String(part.comp), at);
    return everyValue(must(dimensions.find(dimension => dimension.id === shape.dim), shape.dim)).flatMap(value => {
      const sized = sizedScene(recipe, { [recipe.axis]: family }, { ...size, [shape.dim]: value })?.part(id), where = `${String(part.comp)} at ${shape.dim} ${value}`;
      if (!sized || value === size[shape.dim]) return [];
      if (!sized.shape || !shapes.geometry.has(sized.shape)) return [`${where} has no shape`];
      const made = seen(shapes, sized.shape, at), wanted = boxSize(sizedBox(sized, own.box)), drawn = boxSize(made.box);
      return made.bodies !== own.bodies || wanted.some((mm, i) => Math.abs(mm - (drawn[i] as number)) > 0.05) ? [`${where} is ${wanted.join(' x ')} mm in ${own.bodies}, ${sized.shape} is ${drawn.join(' x ')} mm in ${made.bodies}`] : [];
    });
  }));
}

export async function main([steps, folder]: string[]): Promise<number> {
  if (!steps || !folder) throw new InputError('usage: node pipeline/size_shapes.ts <folder with one STEP file per shape, named like the shape> <model folder of the project>');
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
  const problems = sizeShapeProblems(folder);
  process.stdout.write([`${Object.keys(shapes).length} shapes in ${SIZE_SHAPES_FILE}`, ...problems].join('\n') + '\n');
  return problems.length ? 1 : 0;
}

runCli(import.meta.url, main);
