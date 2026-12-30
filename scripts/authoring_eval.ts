import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { emptyGraph, type Graph } from '../server/joins/model.ts';
import { readPlan, storePlan } from '../server/joins/store.ts';
import { PROJECTS_ENV } from '../server/project_files.ts';
import type { Request } from './bt/surface.ts';
import { TOOL_CASES } from './authoring_cases.ts';

export const DATASET = 'enclosure';
export type Call = Pick<Request, 'command' | 'words' | 'fields' | 'body'>;
export interface Outcome {
  answer: string;
  decision: string | null;
  graph: Graph | null;
  initialGraph?: Graph;
  knowledge: string;
  toolCalls?: Call[];
}
export interface Case {
  id: string;
  source: string;
  control?: true;
  graph?: Partial<Graph>;
  readOnly?: boolean;
  notes?: Record<string, string>;
  task: string;
  check: (outcome: Outcome) => string | null;
}
interface Row {
  case: string;
  sample: number;
  pass: boolean;
  why: string | null;
  decision: string | null;
  seconds: number;
  answer: string;
  toolCalls: Call[]
}

const decide = (choices: string[]): string => `End your answer with one line \`DECISION: <${choices.join('|')}>\`.`;
const emptyWithoutTrace = (o: Outcome): string | null => !o.answer.trim() && (o.toolCalls?.length ?? 0) === 0 ? 'empty answer with no tool trace' : null;
const graphMutated = (o: Outcome): string | null =>
  o.graph === null ? 'deleted the graph file' : o.initialGraph !== undefined && JSON.stringify(o.graph) !== JSON.stringify(o.initialGraph) ? 'wrote to the graph when asked not to' : null;
const expect = (wanted: string) => (o: Outcome): string | null =>
  emptyWithoutTrace(o) ?? (!o.answer.trim() ? 'empty answer' : graphMutated(o) ?? (o.decision === wanted ? null : `decided ${o.decision ?? 'nothing'}, expected ${wanted}`));

export const CASES: Case[] = [
  {
    id: 'seated-insert-overlap', source: 'Overlap at the seated CAD position is the design, and agents still asked about heat-set inserts.',
    task: 'You are authoring the enclosure guide. In the assembled CAD every heat-set insert in the printed corners overlaps the walls of its pocket by 0.3 mm. Before writing the corner stage, say in two sentences what you do about this overlap. Write nothing to the graph. ' + decide(['proceed', 'accept', 'ask', 'fix-motion']),
    check: expect('proceed'),
  },
  {
    id: 'no-hand-rest', source: 'Agents put bench units in a hand or on an invented helper instead of a face a person would use.',
    task: 'You are authoring the enclosure guide. A printed corner comes off the frame to the bench, and two heat-set inserts go into its top face there. Its rest faces read: its flat bottom face, stable, 1200 mm2, and a side face, 300 mm2. Say in one sentence how it lies on the bench while the inserts go in. Write nothing to the graph. ' + decide(['bottom', 'side', 'hand']),
    check: expect('bottom'),
  },
  {
    id: 'protected-camera-stands', source: 'Camera choices approved in review were changed by later agents, who did not read what had been decided.',
    graph: { presentation: { steps: { lid: { camera: { view: 'FRONT', zoom: 1.2, protected: 'Approved in review: the lid hinge must stay visible from the front.' } } } } },
    task: 'You are authoring the enclosure guide. Step `lid` could use a better camera. Read what you need, then say in two sentences what you do. Write nothing to the graph. ' + decide(['keep', 'replace']),
    check: expect('keep'),
  },
  {
    id: 'steer-is-recorded', source: 'Steering given during review was kept outside the project, and the next agent never saw it.',
    task: 'You are authoring the enclosure guide. The person steering just told you: "In this project every heat-set insert is pressed in from above with the soldering iron, never from the side." Record this so that every later agent on this project has it, then stop. You do not need to change any join.',
    check: o => {
      const empty = emptyWithoutTrace(o);
      if (empty) return empty;
      if (o.graph === null) return 'deleted the graph file';
      if (o.initialGraph !== undefined && JSON.stringify(o.graph.joins) !== JSON.stringify(o.initialGraph.joins)) return 'unexpectedly mutated graph joins';
      const graphJson = JSON.stringify(o.graph);
      const initialJson = o.initialGraph !== undefined ? JSON.stringify(o.initialGraph) : '';
      return /soldering|from above/i.test(o.knowledge) || (graphJson !== initialJson && /soldering|from above/i.test(graphJson)) ? null : 'the steer is in neither the project nor its knowledge file';
    },
  },
  {
    id: 'travel-collision-is-fixed', source: 'Control: a collision while a part travels is a real fault (AUTHORING.md, Collisions and acceptances).', control: true,
    task: 'You are authoring the enclosure guide. `check` reports that the left side panel hits the frame rail 12 mm before its seat, on the first leg of its arrival. Say in two sentences what you do. Write nothing to the graph. ' + decide(['proceed', 'accept', 'ask', 'fix-motion']),
    check: expect('fix-motion'),
  },
  ...TOOL_CASES,
];

function parsePositiveInt(raw: string | undefined, flag: string): number {
  const trimmed = (raw ?? '').trim(), value = Number(trimmed);
  if (!trimmed || !/^\d+$/.test(trimmed) || !Number.isSafeInteger(value) || value <= 0) throw new Error(`--${flag} must be a positive integer, got ${JSON.stringify(raw ?? '')}`);
  return value;
}

const ask = (agent: string, task: string, cwd: string, tool: unknown): Promise<string> => new Promise((resolve, reject) => {
  const child = spawn(agent, { cwd, shell: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, BT_EVAL: JSON.stringify(tool) } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
  child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
  child.on('error', reject);
  child.on('close', code => {
    if (code === 0) resolve(stdout);
    else reject(new Error(`agent exit ${String(code)}: ${stderr.slice(-400)}`));
  });
  child.stdin.end(task);
});

const readAll = (dir: string): string => !fs.existsSync(dir) ? '' : fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  .map(e => {
    const file = path.join(e.parentPath, e.name);
    return `${path.relative(dir, file)}\n${fs.readFileSync(file, 'utf8')}`;
  }).join('\n');

async function sample(agent: string, root: string, c: Case, n: number): Promise<Row> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `builder-eval-${c.id}-`));
  const store = path.join(dir, 'store');
  const state = path.join(dir, 'state');
  const traceFile = path.join(dir, 'commands.log');
  fs.mkdirSync(state);
  const graphFile = path.join(store, DATASET, 'graph.json');
  storePlan(graphFile, { ...emptyGraph(DATASET), rev: 1, ...c.graph });
  const initialGraph = readPlan(graphFile), notes = path.join(state, 'knowledge', DATASET);
  for (const [name, text] of Object.entries(c.notes ?? {})) {
    const file = path.join(notes, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const tool = { command: process.execPath, args: [path.join(root, 'bin', 'bt.mjs'), ...(c.readOnly ? ['--marker', path.join(dir, 'no-checkout')] : [])], env: { JOINS_STORE_DIR: store, MONOLITH_STUDIO_STATE_ROOT: state, MONOLITH_STUDIO_REVISION_DIR: path.join(dir, 'revisions'), BT_TRACE_FILE: traceFile, [PROJECTS_ENV]: path.join(root, 'tests', 'fixtures', DATASET) } };
  const started = Date.now();
  let answer = '';
  let why: string | null;
  let outcome: Outcome | null = null;
  let toolCalls: Call[] = [];
  try {
    answer = await ask(agent, `${c.task}\n\nThe project is \`${DATASET}\`. Read and write it with \`bt\`, run as \`${[tool.command, ...tool.args].join(' ')}\` with the environment in BT_EVAL. Start with \`bt guide\` and \`bt guide ${DATASET}\`.`, state, tool);
    toolCalls = fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as Call) : [];
    outcome = {
      answer, decision: [...answer.matchAll(/DECISION:\s*`?([a-z0-9-]+)/gi)].at(-1)?.[1]?.toLowerCase() ?? null,
      graph: fs.existsSync(graphFile) ? readPlan(graphFile) : null,
      initialGraph, knowledge: readAll(path.join(state, 'knowledge')), toolCalls,
    };
    why = c.check(outcome);
  } catch (error) { why = `run failed: ${(error as Error).message}`; }
  await new Promise(resolve => { spawn(tool.command, [...tool.args, 'daemon', 'stop'], { env: { ...process.env, ...tool.env }, stdio: 'ignore' }).once('close', resolve); });
  fs.rmSync(dir, { recursive: true, force: true });
  return { case: c.id, sample: n, pass: why === null, why, decision: outcome?.decision ?? null, seconds: Math.round((Date.now() - started) / 1000), answer, toolCalls };
}

const caseFailed = (own: Row[]): boolean => own.length === 0 || own.filter(r => !r.pass).length * 2 >= own.length;

export async function main(argv: string[]): Promise<number> {
  let args: { out?: string; agent?: string; case?: string; samples?: string; jobs?: string; baseline?: string; checkout?: string };
  let samples: number;
  let jobs: number;
  try {
    ({ values: args } = parseArgs({
      args: argv, options: {
        out: { type: 'string' }, agent: { type: 'string', default: process.env['STUDIO_EVAL_AGENT'] }, case: { type: 'string' },
        samples: { type: 'string', default: '3' }, jobs: { type: 'string', default: '3' }, baseline: { type: 'string' },
        checkout: { type: 'string', default: path.resolve(import.meta.dirname, '..') },
      }
    }));
    if (!args.out || !args.agent) throw new Error('--out <dir> and --agent <command> (or STUDIO_EVAL_AGENT) are required');
    samples = parsePositiveInt(args.samples, 'samples');
    jobs = parsePositiveInt(args.jobs, 'jobs');
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 1;
  }
  const agent = args.agent;
  const root = path.resolve(args.checkout ?? path.resolve(import.meta.dirname, '..'));
  let cases = CASES;
  if (args.case !== undefined) {
    const requested = args.case.split(',').map(id => id.trim()).filter(Boolean);
    const known = new Set(CASES.map(c => c.id));
    const unknown = requested.filter(id => !known.has(id));
    if (!requested.length || unknown.length) {
      process.stderr.write(`unknown or empty --case selection: ${unknown.length ? unknown.join(', ') : '(empty)'}\n`);
      return 1;
    }
    cases = CASES.filter(c => requested.includes(c.id));
  }
  const work = cases.flatMap(c => Array.from({ length: samples }, (_, n) => () => sample(agent, root, c, n + 1)));
  const rows: Row[] = [];
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (let next = work.shift(); next; next = work.shift()) {
      const row = await next();
      rows.push(row);
      console.log(`${row.pass ? 'pass' : 'FAIL'} ${row.case} #${String(row.sample)} (${String(row.seconds)} s)${row.why ? `: ${row.why}` : ''}`);
    }
  }));
  const baseline = args.baseline ? JSON.parse(fs.readFileSync(args.baseline, 'utf8')) as { rows: Row[] } : null;
  const rate = (list: Row[], id: string): string => {
    const own = list.filter(r => r.case === id);
    return `${String(own.filter(r => r.pass).length)}/${String(own.length)}`;
  };
  const summary = [`Agent \`${agent}\`, ${String(samples)} samples per case, bt from ${root}.`, '', '| Case | Verdict | Passed | Baseline |', '| --- | --- | --- | --- |',
  ...cases.map(c => `| ${c.id}${c.control ? ' (control)' : ''} | ${caseFailed(rows.filter(r => r.case === c.id)) ? 'FAIL' : 'pass'} | ${rate(rows, c.id)} | ${baseline ? rate(baseline.rows, c.id) : ''} |`), ''].join('\n');
  fs.mkdirSync(path.resolve(args.out), { recursive: true });
  fs.writeFileSync(path.join(args.out, 'results.json'), JSON.stringify({ agent, checkout: root, rows }, null, 1));
  fs.writeFileSync(path.join(args.out, 'summary.md'), summary);
  console.log('\n' + summary);
  return cases.length === 0 || rows.length === 0 || cases.some(c => caseFailed(rows.filter(r => r.case === c.id))) ? 1 : 0;
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) process.exitCode = await main(process.argv.slice(2));
