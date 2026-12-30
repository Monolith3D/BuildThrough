import fs from 'node:fs';
import path from 'node:path';
import { OP_SPECS, TYPE_NOTES } from '../../server/joins/ops.ts';
import { failure, render, type Reply } from './reply.ts';
import { COMMANDS, nearest } from './surface.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const source = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');
const plain = (text: string): Reply => ({ ok: true, text: text.trimEnd() + '\n' });

export const HELP = `node bin/bt.mjs, bt for short

bt <command> <project> [words] [--field value] ['<json>' | --file <json file> | -]

${Object.values(COMMANDS).map(({ usage, summary }) => `  ${usage}\n      ${summary}`).join('\n')}

Every plan operation is a command too, such as \`bt check <project> <join>\` or \`bt set-camera <project> --id <join> ...\`. \`bt ops\` lists them.
A field is given as --field value, or in the JSON. --rev is the revision a write was made against.

  --projects <folder>   a project folder or a folder of them (repeatable, BUILDER_PROJECTS)
  --plugins <folder>    a plugin folder (repeatable, BUILDER_PLUGINS)
  --out <path>          the whole answer as a file, or the folder for pictures
  --full                the whole answer on the screen, past 8 KB
  --timeout <seconds>   when to stop waiting
  --progress            every progress line
`;

export const ops = (): Reply => plain(Object.entries({ ...Object.fromEntries(Object.entries(COMMANDS).map(([name, { summary }]) => [name, summary])), ...Object.fromEntries(Object.entries(OP_SPECS).filter(([name]) => !(name in COMMANDS)).map(([name, { summary }]) => [name, summary])) })
  .map(([name, summary]) => `${name.padEnd(20)}${summary}`).join('\n'));

const TYPE_FILES = ['server/joins/model.ts', 'server/joins/vec.ts'];
let types: Map<string, string> | undefined;
export function typeTexts(): Map<string, string> {
  if (types) return types;
  types = new Map();
  for (const file of TYPE_FILES) {
    const lines = source(file).split('\n');
    for (let at = 0; at < lines.length; at++) {
      const name = /^(?:export )?(?:interface|type|const) (\w+)\b/.exec(lines[at] ?? '')?.[1];
      if (!name || (/^(?:export )?const/.test(lines[at] ?? '') && !/^(?:export )?const [A-Z_]+ = \[.*\] as const/.test(lines[at] ?? ''))) continue;
      let end = at;
      if (/\{\s*$/.test(lines[at] ?? '')) while (end < lines.length && !/^\}/.test(lines[end] ?? '')) end++;
      if (!types.has(name)) types.set(name, lines.slice(at, end + 1).join('\n').replace(/^export /, ''));
    }
  }
  return types;
}

function withUsed(name: string, limit = 7000): string {
  const all = typeTexts(), seen = new Set([name]), notes: string[] = [];
  let text = '';
  for (const each of seen) {
    const own = all.get(each) ?? '';
    if (text.length + own.length > limit) { text += `// bt schema ${each}\n`; continue; }
    text += own + '\n';
    if (TYPE_NOTES[each]) notes.push(`${each}: ${TYPE_NOTES[each]}`);
    for (const [word] of own.matchAll(/\b[A-Z]\w+\b/g)) if (all.has(word)) seen.add(word);
  }
  return [...notes, text].join('\n\n');
}

export function schema(name: string | undefined): Reply {
  if (!name) return plain(`${HELP}\nTypes: ${[...typeTexts()].filter(([, text]) => !text.startsWith('const')).map(([type]) => type).join(', ')}\n\n\`bt schema <command | type>\` shows one.`);
  const command = COMMANDS[name], op = OP_SPECS[name], type = op?.type ?? [...typeTexts().keys()].find(key => key.toLowerCase() === name.toLowerCase());
  if (!command && !op && !type) return render(failure('schema', 'UNKNOWN_NAME', `no command or type ${name}`, { hint: nearest(name).join(', ') || 'bt schema lists them' }));
  const parts = [
    ...(command ? [`bt ${command.usage}`, command.summary] : []),
    ...(op ? [`${name}: ${op.summary}`, ...(op.needs?.length ? [`Needs ${op.needs.join(', ')}.`] : []), `bt ${name === 'batch' ? 'edit' : name} <project> '${JSON.stringify(op.example)}'`] : []),
    ...(type && typeTexts().has(type) ? [withUsed(type)] : []),
  ];
  return plain(parts.join('\n\n'));
}

export const GUIDE_FILE = 'docs/AUTHORING.md';
export function guideSection(name: string | undefined): Reply | null {
  const text = source(GUIDE_FILE);
  if (!name) return plain(text);
  const sections = text.split(/^(?=## )/m).slice(1), wanted = name.toLowerCase().replaceAll('-', ' ');
  const found = sections.filter(section => (section.split('\n')[0] ?? '').toLowerCase().includes(wanted));
  return found.length ? plain(found.join('\n')) : null;
}
export const guideSections = (): string[] => [...source(GUIDE_FILE).matchAll(/^## (.+)$/gm)].map(([, title]) => String(title));

if (import.meta.main) process.stdout.write(process.argv[2] === 'ops' ? ops().text : HELP);
