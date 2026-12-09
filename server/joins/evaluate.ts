import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultStateRoot } from '../studio_local_state.ts';
import { admit } from './locks.ts';
import type { Box, Vec3 } from './vec.ts';
import { boxCenter, boxOf } from './vec.ts';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

export interface EvaluatorSpec {
  kind: string
  rootEnv: string
  script: string
  rows: Record<string, string>
  step: string
  measure: string
}
export interface EvaluatedPart { number: string; name: string; solids: string[]; boxes: Box[]; box: Box; center: Vec3 }
export interface Evaluation { key: string; params: Record<string, string | number>; dir: string; step: string; measure: string; parts: Map<string, EvaluatedPart> }

export function evaluatorSpec(raw: unknown): EvaluatorSpec | null {
  if (!isRecord(raw) || typeof raw['script'] !== 'string' || typeof raw['rootEnv'] !== 'string' || typeof raw['step'] !== 'string' || typeof raw['measure'] !== 'string') return null;
  return {
    kind: String(raw['kind'] ?? 'solidcraft-parametric'), rootEnv: raw['rootEnv'], script: raw['script'],
    rows: isRecord(raw['rows']) ? Object.fromEntries(Object.entries(raw['rows']).map(([k, v]) => [k, String(v)])) : {},
    step: raw['step'], measure: raw['measure'],
  };
}

export function evaluationsDir(root: string, dataset: string): string {
  return path.join(defaultStateRoot(root), 'joins', 'eval', dataset);
}

export function listEvaluations(root: string, dataset: string): { params: Record<string, string | number>; dir: string; step: string; measure: string }[] {
  const base = evaluationsDir(root, dataset);
  if (!fs.existsSync(base)) return [];
  const out: { params: Record<string, string | number>; dir: string; step: string; measure: string }[] = [];
  for (const name of fs.readdirSync(base).sort()) {
    const dir = path.join(base, name), meta = path.join(dir, 'params.json');
    if (!fs.existsSync(meta)) continue;
    try {
      const doc = JSON.parse(fs.readFileSync(meta, 'utf8')) as Json;
      const step = path.join(dir, String(doc['step'] ?? '')), measure = path.join(dir, String(doc['measure'] ?? ''));
      if (isRecord(doc['params']) && fs.existsSync(step) && fs.existsSync(measure)) out.push({ params: doc['params'] as Record<string, string | number>, dir, step, measure });
    } catch { /* a half-written evaluation is not one */ }
  }
  return out;
}

const BODY = /^([A-Za-z0-9]+_\d+)_(.*?)(?:_(\d+))?$/;

export function readEvaluation(entry: { params: Record<string, string | number>; dir: string; step: string; measure: string }, key: string): Evaluation {
  const doc = JSON.parse(fs.readFileSync(entry.measure, 'utf8')) as Json;
  const parts = new Map<string, EvaluatedPart>();
  for (const body of Array.isArray(doc['bodies']) ? doc['bodies'] as unknown[] : []) {
    if (!isRecord(body) || !isRecord(body['bbox'])) continue;
    const name = String(body['name'] ?? '');
    const m = BODY.exec(name);
    if (!m) continue;
    const lo = body['bbox']['min'], hi = body['bbox']['max'];
    if (!Array.isArray(lo) || !Array.isArray(hi)) continue;
    const box: Box = { min: [Number(lo[0]), Number(lo[1]), Number(lo[2])], max: [Number(hi[0]), Number(hi[1]), Number(hi[2])] };
    const number = m[1] as string;
    const part = parts.get(number) ?? { number, name: m[2] as string, solids: [], boxes: [], box, center: [0, 0, 0] };
    part.solids.push(name);
    part.boxes.push(box);
    parts.set(number, part);
  }
  for (const part of parts.values()) { part.box = boxOf(part.boxes); part.center = boxCenter(part.box); }
  return { key, params: entry.params, dir: entry.dir, step: entry.step, measure: entry.measure, parts };
}

export class EvaluationFailed extends Error {}

function takeMachineLock(): () => void {
  const release = admit('whole-design');
  if (!release) throw new EvaluationFailed('another whole-design job (an evaluation or a whole-design read) is running on this machine: one at a time');
  return release;
}

const STOP_FREE_GB = Number(process.env['JOINS_RAM_FLOOR_GB'] ?? 3.5);

let running: Promise<unknown> = Promise.resolve();
export function runEvaluation(root: string, dataset: string, spec: EvaluatorSpec, params: Record<string, string | number>, order: string[], opts: { python: string; minFreeGb: number; timeoutMs: number }): Promise<{ dir: string; ms: number; log: string }> {
  const work = async (): Promise<{ dir: string; ms: number; log: string }> => {
    const modelRoot = process.env[spec.rootEnv] ?? '';
    if (!modelRoot || !fs.existsSync(modelRoot)) throw new EvaluationFailed(`${spec.rootEnv} does not name the parametric model's folder`);
    const script = path.join(modelRoot, spec.script);
    if (!fs.existsSync(script)) throw new EvaluationFailed(`the evaluation script ${script} does not exist`);
    const free = os.freemem() / 2 ** 30;
    if (free < opts.minFreeGb) throw new EvaluationFailed(`a whole-design evaluation waits for ${opts.minFreeGb} GB of free memory, ${free.toFixed(1)} GB is free`);
    const family = String(params[order[0] ?? ''] ?? '');
    const row = spec.rows[family] ?? family;
    const dims = order.slice(1).map(id => String(params[id]));
    const key = [family, ...dims].join('-');
    const dir = path.join(evaluationsDir(root, dataset), key);
    fs.mkdirSync(dir, { recursive: true });
    const t0 = performance.now();
    const release = takeMachineLock();
    let log: string;
    try {
      log = await new Promise<string>((resolve, reject) => {
        const proc = spawn(opts.python, ['-I', script, row, ...dims, dir, '--name', key], { cwd: modelRoot, windowsHide: true });
        let text = '';
        proc.stdout.on('data', chunk => { text += String(chunk); });
        proc.stderr.on('data', chunk => { text += String(chunk); });
        const timer = setTimeout(() => { proc.kill(); reject(new EvaluationFailed(`the evaluation of ${key} took longer than ${Math.round(opts.timeoutMs / 60000)} minutes`)); }, opts.timeoutMs);
        const watch = setInterval(() => {
          const now = os.freemem() / 2 ** 30;
          if (now < STOP_FREE_GB) { proc.kill(); reject(new EvaluationFailed(`free memory fell to ${now.toFixed(1)} GB during the evaluation of ${key}: stopped`)); }
        }, 5000);
        proc.on('exit', code => {
          clearTimeout(timer);
          clearInterval(watch);
          if (code === 0) resolve(text.slice(-2000));
          else reject(new EvaluationFailed(`the model could not be evaluated at ${key} (exit ${String(code)}): ${text.trim().slice(-600)}`));
        });
      });
    } finally {
      release();
    }
    const step = spec.step.replace('{key}', key), measure = spec.measure.replace('{key}', key);
    if (!fs.existsSync(path.join(dir, step)) || !fs.existsSync(path.join(dir, measure))) throw new EvaluationFailed(`the evaluation of ${key} wrote no ${step} and ${measure}`);
    fs.writeFileSync(path.join(dir, 'params.json'), JSON.stringify({ params, step, measure, at: new Date().toISOString() }, null, 1));
    return { dir, ms: Math.round(performance.now() - t0), log };
  };
  const next = running.then(work, work);
  running = next.catch(() => undefined);
  return next;
}
