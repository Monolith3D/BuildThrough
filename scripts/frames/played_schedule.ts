import { launchFrameBrowser, openFramePage } from '../../server/frames/browser.ts';
import { BUILDER_ROOT, builderImport } from '../../server/frames/studio_checkout.ts';
import { Cdp, DEFAULTS, jobFromArgs, landOnStep, loadBuild, readResolvedCode } from '../../server/frames/builder_step_shots.ts';
import { FullOutputError, fullOutputCap, fullOutputPath, writeCappedJson } from '../../server/check_output.ts';
import { isFilled as truthy } from '../../server/json_value.ts';
const { CliParser } = await builderImport<typeof import('../../server/cli_args.ts')>('server/cli_args.ts');

export type ScheduleJob = Record<string, unknown> & { width: number; height: number; steps: number[] };
export interface PlayedRow { key: string; set: string; pool: string; staggered: boolean; channel: string; start: number; duration: number }
export interface PlayedStep { index: number; key: string; span: number; rows: PlayedRow[] }

export const PLAYED_SCHEDULE_JS = `(async()=>{
  const nav=await import('./builder/app-stage-nav.js');
  const {CURSOR_STATE}=await import('./core/state-cursor.js');
  const {SEQUENCE_STATE}=await import('./core/state-sequence.js');
  const {consumerStepTiming,applyConsumerState}=await import('./core/consumer-player.js');
  const {playbackTimelineTracks}=await import('./core/playback-plan.js');
  const {timelineRecord}=await import('./core/stage-timeline.js');
  const turns=t=>t.mid!=null||JSON.stringify(t.from)!==JSON.stringify(t.to);
  const steps=[];
  for(let index=CURSOR_STATE.cur;index!=null;index=nav.chainNext(index)){
    const timing=consumerStepTiming(index), plan=applyConsumerState(index,0), record=timelineRecord(SEQUENCE_STATE.SEQ,index), rows=[];
    for(const r of plan?.dynamicRecords||[]){
      if(r.smart){ rows.push({key:r.key,set:'',pool:'',staggered:false,channel:'smart',start:r.start,duration:r.duration}); continue; }
      const tracks=playbackTimelineTracks(record,r.key,r.cv), lead=tracks.find(t=>t.set)||tracks[0]||{};
      const set=lead.set||r.key, pool=lead.xf?'xf|'+lead.xf:'set|'+set, staggered=tracks.some(t=>Number(t.behaviors&&t.behaviors.staggerMs)>0);
      const offset=typeof r.slotOffset==='number'?r.slotOffset:0, row=(channel,start,duration)=>rows.push({key:r.key,set,pool,staggered,channel,start,duration});
      if(r.scheduled) tracks.forEach(t=>{ if(t.channel==='translation'&&turns(t)) row('translation',(+t.startMs||0)+offset,+t.durationMs||timing.dur); });
      else if(r.dist>1e-3) row('translation',r.start,r.duration);
      if(r.magazine&&r.magazine.order>0&&r.start>r.magazine.groupStart) row('feed',r.magazine.groupStart,r.start-r.magazine.groupStart);
      if(r.rotates) tracks.forEach(t=>{ if(t.channel==='rotation'&&turns(t)) row('rotation',(+t.startMs||0)+offset,+t.durationMs||1); });
    }
    steps.push({index,key:SEQUENCE_STATE.SEQ.steps[index].key||'',span:timing.span,rows});
  }
  return steps;
})()`;

type Interval = [number, number];
function union(intervals: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [a, b] of [...intervals].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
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
    const entry = bySet.get(row.set) ?? { pool: row.pool, windows: [] };
    entry.windows.push([row.start, row.start + row.duration]);
    bySet.set(row.set, entry);
  }
  const sets = [...bySet].map(([set, entry]) => ({ set, pool: entry.pool, windows: union(entry.windows) }));
  const out: [string, string, string, number][] = [];
  sets.forEach((a, i) => sets.slice(i + 1).forEach(b => {
    if (a.pool !== b.pool) return;
    const ms = intersection(a.windows, b.windows);
    if (ms > 1e-6) out.push([a.pool, a.set, b.set, ms]);
  }));
  return out;
}

export function formatStep(label: string, step: PlayedStep): string[] {
  const lines = [`${label} [${step.key}] index ${step.index} span ${step.span} ms`];
  const groups = new Map<string, Map<string, number>>();
  for (const row of step.rows) {
    const head = `${row.set}${row.staggered ? ' (staggered)' : ''}`;
    const windows = groups.get(head) ?? new Map<string, number>();
    const window = `${row.channel} ${row.start}-${row.start + row.duration}`;
    windows.set(window, (windows.get(window) ?? 0) + 1);
    groups.set(head, windows);
  }
  for (const [head, windows] of groups) lines.push(`  ${head}: ${[...windows].map(([w, n]) => `${w} ms x${n}`).join(', ')}`);
  const overlaps = stepOverlaps(step);
  lines.push(overlaps.length
    ? `  OVERLAP: ${overlaps.map(([pool, a, b, ms]) => `${a} and ${b} (${pool}) move together for ${ms} ms`).join('; ')}`
    : '  overlap: none (each staggered part finishes before the next of its pool starts)');
  return lines;
}

export async function playedSchedule(job: ScheduleJob): Promise<{ label: string; steps: PlayedStep[] }[]> {
  const browser = await launchFrameBrowser();
  try {
    const { socket } = await openFramePage(browser, { width: job.width, height: job.height });
    const c = new Cdp(socket);
    await c.send('Emulation.setDeviceMetricsOverride', { width: job.width, height: job.height, deviceScaleFactor: 1, mobile: false });
    await loadBuild(c, job, job.steps[0] ?? 1);
    const code = await readResolvedCode(c), out: { label: string; steps: PlayedStep[] }[] = [];
    for (const n of job.steps) {
      const label = await landOnStep(c, job, code, n);
      out.push({ label, steps: await c.eval(PLAYED_SCHEDULE_JS, true) as PlayedStep[] });
    }
    return out;
  } finally {
    await browser.close();
  }
}

export async function main(argv: string[]): Promise<number> {
  const cli = new CliParser('played_schedule.ts');
  cli.option('--base', { default: DEFAULTS.base, help: 'URL of the running Builder server' });
  cli.option('--project'); cli.option('--code'); cli.option('--stage'); cli.option('--steps');
  cli.option('--json', { help: 'also write the complete schedule here, a path inside the ephemeral root (single-use)' });
  cli.option('--full', { action: 'store_true', help: 'also write the complete schedule in a new run folder under the ephemeral root' });
  cli.option('--full-cap-mb', { type: 'float', default: null, help: 'stop and remove a complete schedule past this size (default 200)' });
  cli.option('--timeout', { type: 'float', default: DEFAULTS.timeout });
  cli.option('--settle', { type: 'float', default: DEFAULTS.settle });
  const args = cli.parse(argv);
  const missing = ['project', 'code', 'stage', 'steps'].filter(key => !truthy(args[key]));
  if (missing.length) { process.stderr.write(`${cli.usage()}\nplayed_schedule.ts: error: missing ${missing.map(k => '--' + k).join(', ')}\n`); return 2; }
  let out: string | null = null, cap = 0;
  try {
    if (truthy(args.json) || args.full) {
      cap = fullOutputCap(args.full_cap_mb);
      out = fullOutputPath(truthy(args.json) ? String(args.json) : null, 'played-schedule', 'played-schedule.json', process.env, [BUILDER_ROOT]);
    }
  } catch (error) {
    if (!(error instanceof FullOutputError)) throw error;
    process.stderr.write(`played_schedule.ts: error: ${error.message}\n`);
    return 2;
  }
  const job = jobFromArgs({ ...args, width: Number(DEFAULTS.width), height: Number(DEFAULTS.height) }) as ScheduleJob;
  const result = await playedSchedule(job);
  for (const { label, steps } of result) for (const step of steps) process.stdout.write(formatStep(label.trim(), step).join('\n') + '\n');
  if (out !== null) {
    try { process.stdout.write(`complete schedule: ${out} (${writeCappedJson(out, cap, result)} bytes, single-use: delete it after reading)\n`); }
    catch (error) {
      if (!(error instanceof FullOutputError)) throw error;
      process.stderr.write(`played_schedule.ts: error: ${error.message}\n`);
      return 2;
    }
  }
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
