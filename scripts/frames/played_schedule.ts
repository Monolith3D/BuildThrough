import { launchFrameBrowser, openFramePage } from '../../server/frames/browser.ts';
import { BUILDER_ROOT, builderImport } from '../../server/frames/studio_checkout.ts';
import { Cdp, DEFAULTS, jobFromArgs, landOnStep, loadBuild, readResolvedCode } from '../../server/frames/builder_step_shots.ts';
import { FullOutputError, fullOutputCap, fullOutputPath, writeCappedJson } from '../../server/check_output.ts';
import { isFilled as truthy } from '../../server/json_value.ts';
const { CliParser } = await builderImport<typeof import('../../server/cli_args.ts')>('server/cli_args.ts');

export type ScheduleJob = Record<string, unknown> & { width: number; height: number; steps: number[] };
export interface PlayedRow {
  key: string;
  set: string;
  pool: string;
  staggered: boolean;
  channel: string;
  start: number;
  duration: number
}
export interface PlayedStep {
  index: number;
  key: string;
  span: number;
  rows: PlayedRow[]
}

export const PLAYED_SCHEDULE_JS = `(async()=>{
  const nav=await import('./builder/app-stage-nav.js');
  const {CURSOR_STATE}=await import('./core/state-cursor.js');
  const {showPage}=await import('./core/page-player.js');
  const {runMs}=await import('./core/motion.js');
  const goes=m=>m.turn?m.turn[2]!=null||JSON.stringify(m.turn[0])!==JSON.stringify(m.turn[1]):JSON.stringify(m.from)!==JSON.stringify(m.to),steps=[];
  for(let index=CURSOR_STATE.cur;index!=null;index=nav.chainNext(index)){
    const scene=showPage(index,0),rows=[];
    for(const r of scene?.moving||[]){
      const {start,ms,offset,queue}=r.plan;
      if(r.smart){rows.push({key:r.key,set:'',pool:'',staggered:false,channel:'smart',start,duration:ms});continue;}
      const moves=scene.page.movesOf(r.key),lead=moves.find(m=>m.cart)||moves[0]||{},set=lead.cart||r.key,pool=lead.pool?'xf|'+lead.pool:'set|'+set,staggered=moves.some(m=>m.how.stagger>0);
      const row=(channel,from,duration)=>rows.push({key:r.key,set,pool,staggered,channel,start:from,duration});
      if(r.legs)moves.forEach(m=>{if(!m.turn&&goes(m))row('translation',m.start+offset,runMs(m));});
      else if(r.far>1e-3)row('translation',start,ms);
      if(queue&&queue.ahead.length&&start>queue.ahead[0])row('feed',queue.ahead[0],start-queue.ahead[0]);
      if(r.turns)moves.forEach(m=>{if(m.turn&&goes(m))row('rotation',m.start+offset,m.ms);});
    }
    if(scene)steps.push({index,key:scene.page.id,span:scene.plan.span,rows});
  }
  return steps;
})()`;

type Interval = [number, number];
function union(intervals: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [a, b] of [...intervals].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
function intersection(a: Interval[], b: Interval[]): number {
  let total = 0;
  for (const [a0, a1] of a) for (const [b0, b1] of b) total += Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  return total;
}

export function stepOverlaps(step: PlayedStep): [string, string, string, number][] {
  const bySet = new Map<string, { pool: string; windows: Interval[] }>();
  for (const row of step.rows) {
    if (!row.staggered || row.channel === 'feed' || row.duration <= 0) continue;
    let entry = bySet.get(row.set);
    if (!entry) bySet.set(row.set, entry = { pool: row.pool, windows: [] });
    entry.windows.push([row.start, row.start + row.duration]);
  }
  const sets = [...bySet].map(([set, e]) => ({ set, pool: e.pool, windows: union(e.windows) }));
  const out: [string, string, string, number][] = [];
  sets.forEach((a, i) => sets.slice(i + 1).forEach(b => {
    if (a.pool === b.pool) {
      const ms = intersection(a.windows, b.windows);
      if (ms > 1e-6) out.push([a.pool, a.set, b.set, ms]);
    }
  }));
  return out;
}

export function formatStep(label: string, step: PlayedStep): string[] {
  const lines = [`${label} [${step.key}] index ${step.index} span ${step.span} ms`];
  const groups = new Map<string, Map<string, number>>();
  for (const row of step.rows) {
    const head = `${row.set}${row.staggered ? ' (staggered)' : ''}`;
    const w = `${row.channel} ${row.start}-${row.start + row.duration}`;
    let windows = groups.get(head);
    if (!windows) groups.set(head, windows = new Map<string, number>());
    windows.set(w, (windows.get(w) ?? 0) + 1);
  }
  for (const [head, windows] of groups) lines.push(`  ${head}: ${[...windows].map(([w, n]) => `${w} ms x${n}`).join(', ')}`);
  const overlaps = stepOverlaps(step);
  lines.push(overlaps.length ? `  OVERLAP: ${overlaps.map(([pool, a, b, ms]) => `${a} and ${b} (${pool}) move together for ${ms} ms`).join('; ')}` : '  overlap: none (each staggered part finishes before the next of its pool starts)');
  return lines;
}

export async function playedSchedule(job: ScheduleJob): Promise<{ label: string; steps: PlayedStep[] }[]> {
  const browser = await launchFrameBrowser();
  try {
    const c = new Cdp((await openFramePage(browser, { width: job.width, height: job.height })).socket);
    await c.send('Emulation.setDeviceMetricsOverride', { width: job.width, height: job.height, deviceScaleFactor: 1, mobile: false });
    await loadBuild(c, job, job.steps[0] ?? 1);
    const code = await readResolvedCode(c), out: { label: string; steps: PlayedStep[] }[] = [];
    for (const n of job.steps) out.push({ label: await landOnStep(c, job, code, n), steps: await c.eval(PLAYED_SCHEDULE_JS, true) as PlayedStep[] });
    return out;
  } finally { await browser.close(); }
}

export async function main(argv: string[]): Promise<number> {
  const cli = new CliParser('played_schedule.ts').option('--base', { default: DEFAULTS.base, help: 'URL of the running Builder server' })
    .option('--project').option('--code').option('--stage').option('--steps')
    .option('--json', { help: 'also write the complete schedule here, a path inside the ephemeral root (single-use)' })
    .option('--full', { action: 'store_true', help: 'also write the complete schedule in a new run folder under the ephemeral root' })
    .option('--full-cap-mb', { type: 'float', default: null, help: 'stop and remove a complete schedule past this size (default 200)' })
    .option('--timeout', { type: 'float', default: DEFAULTS.timeout }).option('--settle', { type: 'float', default: DEFAULTS.settle });
  const args = cli.parse(argv);
  const missing = ['project', 'code', 'stage', 'steps'].filter(k => !truthy(args[k]));
  if (missing.length) {
    process.stderr.write(`${cli.usage()}\nplayed_schedule.ts: error: missing ${missing.map(k => '--' + k).join(', ')}\n`);
    return 2;
  }
  let out: string | null = null, cap = 0;
  try {
    if (truthy(args.json) || args.full) {
      cap = fullOutputCap(args.full_cap_mb);
      out = fullOutputPath(truthy(args.json) ? String(args.json) : null, 'played-schedule', 'played-schedule.json', process.env, [BUILDER_ROOT]);
    }
  }
  catch (error) {
    if (!(error instanceof FullOutputError)) throw error;
    process.stderr.write(`played_schedule.ts: error: ${error.message}\n`);
    return 2;
  }
  const result = await playedSchedule(jobFromArgs({ ...args, width: Number(DEFAULTS.width), height: Number(DEFAULTS.height) }) as ScheduleJob);
  for (const { label, steps } of result) for (const step of steps) process.stdout.write(formatStep(label.trim(), step).join('\n') + '\n');
  if (out !== null) {
    try {
      process.stdout.write(`complete schedule: ${out} (${writeCappedJson(out, cap, result)} bytes, single-use: delete it after reading)\n`);
    }
    catch (error) {
      if (!(error instanceof FullOutputError)) throw error;
      process.stderr.write(`played_schedule.ts: error: ${error.message}\n`);
      return 2;
    }
  }
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
