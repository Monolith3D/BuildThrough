import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { emptyGraph } from '../server/joins/model.ts';
import { CASES, DATASET } from './authoring_eval_cases.ts';
import type { Case, Outcome } from './authoring_eval_cases.ts';

interface Row { case: string; sample: number; pass: boolean; why: string | null; decision: string | null; seconds: number; answer: string; toolCalls: string[] }

function parsePositiveInt(raw: string | undefined, flag: string): number {
  const trimmed = (raw ?? '').trim();
  const value = Number(trimmed);
  if (!trimmed || !/^\d+$/.test(trimmed) || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`--${flag} must be a positive integer, got ${JSON.stringify(raw ?? '')}`);
  }
  return value;
}

function ask(agent: string, task: string, cwd: string, mcp: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(agent, { cwd, shell: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, STUDIO_EVAL_MCP: JSON.stringify(mcp) } });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', code => { if (code === 0) resolve(stdout); else reject(new Error(`agent exit ${String(code)}: ${stderr.slice(-400)}`)); });
    child.stdin.end(task);
  });
}

function readAll(dir: string): string {
  if (!fs.existsSync(dir)) return '';
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => { const file = path.join(e.parentPath, e.name); return `${path.relative(dir, file)}\n${fs.readFileSync(file, 'utf8')}`; }).join('\n');
}

async function sample(agent: string, root: string, c: Case, n: number): Promise<Row> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `builder-eval-${c.id}-`));
  const store = path.join(dir, 'store'), state = path.join(dir, 'state');
  const traceFile = path.join(dir, 'mcp-trace.log');
  fs.mkdirSync(path.join(store, DATASET), { recursive: true });
  fs.mkdirSync(state);
  const graphFile = path.join(store, DATASET, 'graph.json');
  const initialGraph = { ...emptyGraph(DATASET), rev: 1, ...(c.graph ?? {}) } as Record<string, unknown>;
  fs.writeFileSync(graphFile, JSON.stringify(initialGraph));
  const mcp = { command: process.execPath, args: [path.join(root, 'scripts', 'joins_mcp.ts')], env: {
    JOINS_STORE_DIR: store, MONOLITH_STUDIO_STATE_ROOT: state,
    JOINS_MCP_TRACE_FILE: traceFile,
    MONOLITH_STUDIO_LOCAL_REGISTRY: path.join(root, 'tests', 'fixtures', DATASET, 'datasets.json') } };
  const started = Date.now();
  let answer = '', why: string | null, outcome: Outcome | null = null;
  let toolCalls: string[] = [];
  try {
    answer = await ask(agent, `${c.task}\n\nThe project's dataset is \`${DATASET}\`, and the join tools are connected.`, state, mcp);
    toolCalls = fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').split(/\r?\n/).filter(Boolean) : [];
    outcome = {
      answer,
      decision: [...answer.matchAll(/DECISION:\s*`?([a-z-]+)/gi)].at(-1)?.[1]?.toLowerCase() ?? null,
      graph: fs.existsSync(graphFile) ? JSON.parse(fs.readFileSync(graphFile, 'utf8')) as Record<string, unknown> : null,
      initialGraph,
      knowledge: readAll(path.join(state, 'knowledge')),
      toolCalls,
    };
    why = c.check(outcome);
  } catch (error) {
    why = `run failed: ${(error as Error).message}`;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { case: c.id, sample: n, pass: why === null, why, decision: outcome?.decision ?? null, seconds: Math.round((Date.now() - started) / 1000), answer, toolCalls };
}

function caseFailed(own: Row[]): boolean {
  return own.length === 0 || own.filter(r => !r.pass).length * 2 >= own.length;
}

export async function main(argv: string[]): Promise<number> {
  let args: { out?: string; agent?: string; case?: string; samples?: string; jobs?: string; baseline?: string; checkout?: string };
  let samples: number;
  let jobs: number;
  try {
    ({ values: args } = parseArgs({ args: argv, options: {
      out: { type: 'string' }, agent: { type: 'string', default: process.env['STUDIO_EVAL_AGENT'] }, case: { type: 'string' },
      samples: { type: 'string', default: '3' }, jobs: { type: 'string', default: '3' }, baseline: { type: 'string' },
      checkout: { type: 'string', default: path.resolve(import.meta.dirname, '..') },
    } }));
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
  const rate = (list: Row[], id: string): string => { const own = list.filter(r => r.case === id); return `${String(own.filter(r => r.pass).length)}/${String(own.length)}`; };
  const summary = [`Agent \`${agent}\`, ${String(samples)} samples per case, join tools from ${root}.`, '',
    '| Case | Verdict | Passed | Baseline |', '| --- | --- | --- | --- |',
    ...cases.map(c => {
      const own = rows.filter(r => r.case === c.id);
      return `| ${c.id}${c.control ? ' (control)' : ''} | ${caseFailed(own) ? 'FAIL' : 'pass'} | ${rate(rows, c.id)} | ${baseline ? rate(baseline.rows, c.id) : ''} |`;
    }), ''].join('\n');
  fs.mkdirSync(path.resolve(args.out), { recursive: true });
  fs.writeFileSync(path.join(args.out, 'results.json'), JSON.stringify({ agent, checkout: root, rows }, null, 1));
  fs.writeFileSync(path.join(args.out, 'summary.md'), summary);
  console.log('\n' + summary);

  const anyFailed = cases.length === 0 || rows.length === 0 || cases.some(c => caseFailed(rows.filter(r => r.case === c.id)));
  return anyFailed ? 1 : 0;
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) process.exitCode = await main(process.argv.slice(2));
