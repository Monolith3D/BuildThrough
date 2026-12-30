import { OP_SPECS, READ_OPS, WRITE_OPS } from '../../server/joins/ops.ts';

export type Json = Record<string, unknown>;
export interface Request {
  command: string;
  words: string[];
  fields: Json;
  body?: unknown;
  cwd: string;
  out?: string;
  full?: boolean;
  timeout?: number;
  marker?: string;
}
export interface Command { usage: string; summary: string; writes?: true; project?: false; seconds?: number }

export const COMMANDS: Readonly<Record<string, Command>> = {
  guide: { usage: 'guide [section] | guide <project>', summary: 'How to author a guide, or what is settled in a project.', project: false },
  schema: { usage: 'schema [command | type]', summary: 'Fields, types and a working example.', project: false },
  ops: { usage: 'ops', summary: 'Every command, one line each.', project: false },
  daemon: { usage: 'daemon <status | stop>', summary: 'The warm process behind this command.', project: false },
  status: { usage: 'status <project>', summary: 'Revision, stages, files and whether the project can be written.' },
  find: { usage: 'find <project> <words...>', summary: 'Joins, steps, parts and options that hold every word.' },
  show: { usage: 'show <project> [join | step | stage | option | part | build] [ids...]', summary: 'What is stored, also in a project without a plan.' },
  measure: { usage: "measure <project> '[{\"op\": \"distance\", ...}, ...]'", summary: 'Several geometry reads together. config and at apply to all of them.' },
  look: { usage: 'look <project> <joins...> [--chapter <stage>] [--mode shots | data | appearance | motion] [--out <folder>]', summary: 'Pictures of steps, with their paths in frames.', seconds: 1800 },
  edit: { usage: "edit <project> --rev <n> --reason <why> '<write or [writes]>'", summary: 'Writes to the plan, all or nothing.', writes: true },
  batch: { usage: "batch '[{\"op\": ..., \"dataset\": ...}, ...]'", summary: 'Any requests, answered in order.', project: false, seconds: 1800 },
  import: { usage: 'import <project> [--project-dir <folder>] [--step <file>]', summary: 'Shows what the STEP export would change.', seconds: 3600 },
  apply: { usage: 'apply <project> [--promote] [--project-dir <folder>] [--step <file>] [--fastener | --press-in | --neither <part>]', summary: 'Takes the import over, or says which round parts are fasteners.', writes: true, seconds: 3600 },
  sync: { usage: 'sync <project> [--write]', summary: 'Matrix and derived files against the model.', seconds: 1800 },
  diff: { usage: 'diff <project> <from> [to]', summary: 'Two plan revisions, or two guide or plan files.' },
  verify: { usage: 'verify <project> [--only sequence,dataset,pins,cameras,playback,journey] [--changed] [--bundle <folder>] [--against <record>]', summary: 'Every release check of a project.', seconds: 7200 },
};

const listed = (value: unknown): Json[] => (Array.isArray(value) ? value : [value]).filter((v): v is Json => typeof v === 'object' && v !== null);
export const withDefaults = (op: string, fields: Json): Json => op === 'compile' ? { write: false, ...fields } : fields;
const opWrites = (op: string, fields: Json): boolean =>
  WRITE_OPS.has(op) || ['build', 'renumber', 'seed', 'declare-deflection', 'remove-deflection'].includes(op) || (op === 'compile' && withDefaults(op, fields)['write'] !== false);

export function writes({ command, fields, body }: Request): boolean {
  if (command === 'batch') return listed(body).some(item => opWrites(String(item['op']), item));
  if (command === 'sync') return fields['write'] === true;
  return COMMANDS[command]?.writes ?? opWrites(command, { ...(Array.isArray(body) ? {} : listed(body)[0]), ...fields });
}

export function projectsOf({ command, words, body }: Request): string[] {
  if (command === 'batch') return [...new Set(listed(body).map(item => String(item['dataset'] ?? '')).filter(Boolean))].sort();
  return words.slice(0, 1).map(String);
}

export const writtenProjects = (request: Request): string[] => request.command !== 'batch' ? projectsOf(request)
  : [...new Set(listed(request.body).filter(item => opWrites(String(item['op']), item)).map(item => String(item['dataset'] ?? '')))].sort();

const LOOKUPS = new Set(['guide', 'status', 'find', 'show', 'diff', 'configuration', 'facts', 'catalog', 'inventory']);
export const isLookup = ({ command, fields, body }: Request): boolean => LOOKUPS.has(command) && ![fields, ...listed(body)].some(({ joined }) => joined === true);
export const laneOf = (request: Request): string => isLookup(request) ? 'lookups' : projectsOf(request).join(',');
export const alwaysReadable = ({ command }: Request): boolean => command === 'status' || command === 'guide';

const DEFAULT_SECONDS = 600, GEOMETRY_SECONDS = 180;
export function deadlineSeconds(request: Request): number {
  if (request.timeout) return request.timeout;
  const { command, fields, body } = request, inner = listed(body), asked = Math.max(0, ...[fields, ...inner].map(f => Number(f['timeoutMs'] ?? 0) / 1000));
  const of = (op: string): number => OP_SPECS[op]?.seconds ?? (READ_OPS.has(op) ? GEOMETRY_SECONDS : DEFAULT_SECONDS);
  const usual = Math.max(COMMANDS[command]?.seconds ?? of(command), ...inner.map(item => of(String(item['op'] ?? command))), ...[fields, ...inner].map(f => f['verdicts'] === true ? of('compile') : 0));
  return Math.max(usual, asked && asked + 120);
}

export function nearest(name: string): string[] {
  const all = [...Object.keys(COMMANDS), ...Object.keys(OP_SPECS)], parts = name.toLowerCase().split(/[-_]/);
  return all.filter(known => parts.some(part => part.length > 2 && known.includes(part.slice(0, 5)))).slice(0, 8);
}
