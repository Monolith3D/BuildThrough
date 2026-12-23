import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OperationError } from '../server/errors.ts';
import type { Message_ProgressRange, OpenCascade, TDF_Label, TopLoc_Location, TopoDS_Shape } from '../core/step-assembly/occt-types.ts';

export type Oc = OpenCascade;
const BUILDER = path.resolve(import.meta.dirname, '..');

interface KernelModule {
  compileKernel(o: { moduleUrl: string; wasmBinary: Uint8Array }): Promise<unknown>;
  instantiateKernel(compiled: unknown): Promise<{ oc: Oc }>
}
interface FixtureModule { kernelFixture(): { glue: string; wasm: string; missing: string[] } }

let compiled: Promise<{ kernel: KernelModule; compiled: unknown }> | null = null;

async function compileOnce(): Promise<{ kernel: KernelModule; compiled: unknown }> {
  const kernel = await import(pathToFileURL(path.join(BUILDER, 'core', 'step-assembly', 'kernel.ts')).href) as KernelModule;
  const fixture = (await import(pathToFileURL(path.join(BUILDER, 'scripts', 'cache-step-kernel.ts')).href) as FixtureModule).kernelFixture();
  if (fixture.missing.length) throw new OperationError('the pinned OpenCascade kernel is not cached; run node scripts/cache-step-kernel.ts');
  return { kernel, compiled: await kernel.compileKernel({ moduleUrl: pathToFileURL(fixture.glue).href, wasmBinary: fs.readFileSync(fixture.wasm) }) };
}

export async function freshKernel(): Promise<Oc> {
  if (!compiled) {
    compiled = compileOnce();
    compiled.catch(() => { compiled = null; });
  }
  const { kernel, compiled: module } = await compiled;
  return (await kernel.instantiateKernel(module)).oc;
}

export function labelEntry(label: TDF_Label): string {
  const tags: number[] = [];
  for (let current = label; !current.IsNull(); current = current.Father()) tags.push(current.Tag());
  return tags.reverse().join(':');
}

export function locationValues(location: TopLoc_Location): number[] {
  const trsf = location.Transformation(), out: number[] = [];
  for (let row = 1; row <= 3; row++) for (let col = 1; col <= 4; col++) out.push(trsf.Value(row, col));
  return out;
}

export const shapeTypeName = (shape: TopoDS_Shape): string => String(shape.ShapeType()).replace(/^TopAbs_/, '');
export const isCompound = (oc: Oc, shape: TopoDS_Shape): boolean => shape.ShapeType() === oc.TopAbs_ShapeEnum.TopAbs_COMPOUND;
export const progress = (oc: Oc): Message_ProgressRange => new oc.Message_ProgressRange();
