// A project of two parts, one for each type of build, for the tests that boot the Builder without a page.
import fs from 'node:fs';
import path from 'node:path';

/** Writes the project `fixture` under a scratch root and returns its manifest. */
export function headlessProject(root: string): Record<string, unknown> {
  const base = path.join(root, 'variants/projects/fixture');
  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(path.join(root, 'variants/_settings'), { recursive: true });
  const manifest = { 'fixture:1': { parts: [{ occId: 'b1', rel: ['Right corner:1', 'Machined FL:1', 'Body:1'] }, { occId: 'b2', rel: ['Right corner:1', 'Printed FI:1', 'Body:1'] }] } };
  const row = (id: string, type: string, other: string) => ({ id, name: id, section: 'parts', sourceType: 'cad-subassembly', sourcePath: `Right corner+${id}`, occurrences: [id], cells: { type: { [type]: 'need', [other]: 'out' } } });
  const matrix = { axes: [{ id: 'type', values: [{ code: 'FL', default: true }, { code: 'FI' }] }], sections: [{ id: 'parts', label: 'Parts' }], rows: [row('b1', 'FL', 'FI'), row('b2', 'FI', 'FL')] };
  for (const [file, doc] of [['variants/_settings/builder.json', {}], ['variants/projects/fixture/manifest.json', manifest], ['variants/projects/fixture/decision_matrix.json', matrix]] as const) fs.writeFileSync(path.join(root, file), JSON.stringify(doc));
  return manifest;
}
