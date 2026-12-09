// Shared set-up for the pipeline tests that need the OpenCascade kernel.
//
// The kernel is 23 MB of WASM that scripts/cache-step-kernel.ts verifies into a
// local cache. A test never downloads it: without it the test is skipped, and
// the JS runner reports the skip with this reason.
import fs from 'node:fs';
import { kernelFixture } from '../../scripts/cache-step-kernel.ts';
import { freshKernel } from '../../pipeline/step_kernel.ts';

/** The skip reason for every test in a file that needs the kernel, or false when the kernel is cached. */
export function kernelSkip(): string | false {
  const fixture = kernelFixture();
  if (!fixture.missing.length) return false;
  const reason = 'no complete STEP kernel at ' + fixture.cache + '. Run node scripts/cache-step-kernel.ts first.';
  console.log('SKIPPED: ' + reason);
  return reason;
}

/** A 20 x 30 x 10 box written as STEP by the kernel (test_clean_platform.write_box_step). */
export async function writeBoxStep(target: string): Promise<void> {
  const oc = await freshKernel();
  const shape = new oc.BRepPrimAPI_MakeBox(20.0, 30.0, 10.0).Shape();
  const writer = new oc.STEPControl_Writer();
  writer.Transfer(shape, oc.STEPControl_StepModelType.STEPControl_AsIs, true, new oc.Message_ProgressRange());
  const staged = '/box.step';
  const status = writer.Write(staged);
  if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) throw new Error('box STEP write failed: ' + String(status));
  fs.writeFileSync(target, oc.FS.readFile(staged));
  oc.FS.unlink(staged);
}

/**
 * One product of a written assembly: its STEP PRODUCT id and name, and either a box of this size at its local origin
 * or the occurrences of a sub-assembly (of products listed before it).
 */
export interface AssemblyProduct { key: string; id: string; name: string; size?: [number, number, number]; children?: AssemblyOccurrence[] }
/** One occurrence of a product directly under the assembly root: its occurrence name and its translation (mm). */
export interface AssemblyOccurrence { product: string; name: string; at: [number, number, number] }

/**
 * An assembly STEP written by the kernel's XCAF writer, then given the product ids, product names and occurrence
 * names a CAD export writes, which the writer cannot (a product id that is not its name, names of question marks).
 */
export async function writeAssemblyStep(target: string, root: string, products: AssemblyProduct[], occurrences: AssemblyOccurrence[]): Promise<void> {
  const oc = await freshKernel();
  const ext = (value: string) => new oc.TCollection_ExtendedString(value, true);
  const doc = new oc.TDocStd_Document(ext('XmlXCAF'));
  const shapes = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
  const labels = new Map<string, ReturnType<typeof shapes.NewShape>>();
  const named: AssemblyOccurrence[] = [];
  const place = (assembly: ReturnType<typeof shapes.NewShape>, occurrence: AssemblyOccurrence): void => {
    const trsf = new oc.gp_Trsf();
    trsf.SetValues(1, 0, 0, occurrence.at[0], 0, 1, 0, occurrence.at[1], 0, 0, 1, occurrence.at[2]);
    const label = labels.get(occurrence.product);
    if (label === undefined) throw new Error('no product ' + occurrence.product);
    oc.TDataStd_Name.Set(shapes.AddComponent(assembly, label, new oc.TopLoc_Location(trsf)), ext(`ZZOCC${named.length}ZZ`));
    named.push(occurrence);
  };
  products.forEach((product, index) => {
    let label;
    if (product.size) label = shapes.AddShape(new oc.BRepPrimAPI_MakeBox(...product.size).Shape(), false, false);
    else {
      label = shapes.NewShape();
      for (const child of product.children ?? []) place(label, child);
    }
    oc.TDataStd_Name.Set(label, ext(`ZZPRD${index}ZZ`));
    labels.set(product.key, label);
  });
  const top = shapes.NewShape();
  oc.TDataStd_Name.Set(top, ext(root));
  for (const occurrence of occurrences) place(top, occurrence);
  shapes.UpdateAssemblies();
  const writer = new oc.STEPCAFControl_Writer();
  writer.SetNameMode(true);
  const staged = '/assembly.step';
  if (!writer.Perform(doc, staged, new oc.Message_ProgressRange())) throw new Error('assembly STEP write failed');
  let text = new TextDecoder().decode(oc.FS.readFile(staged));
  oc.FS.unlink(staged);
  products.forEach((product, index) => {
    const token = `ZZPRD${index}ZZ`;
    text = text.split(`PRODUCT('${token}','${token}'`).join(`PRODUCT('${product.id}','${product.name}'`);
  });
  named.forEach((occurrence, index) => { text = text.split(`'ZZOCC${index}ZZ'`).join(`'${occurrence.name}'`); });
  if (/ZZ(?:PRD|OCC)\d+ZZ/.test(text)) throw new Error('an assembly name was not written where expected');
  fs.writeFileSync(target, text);
}
