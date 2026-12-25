import fs from 'node:fs';
import path from 'node:path';
import type { Guide } from '../../core/guide.ts';
import { matrixAxes, parseConfigCode } from '../../core/build-lanes.js';
import { applySizeKeys } from '../../core/dimensions.js';
import { bounded, FullOutputError, fullOutputCap, fullOutputPath, STEP_LIMIT, writeCappedJson } from '../check_output.ts';
import { CliParser, runCli } from '../cli_args.ts';
import { datasetDocument, datasetRows } from '../dataset_documents.ts';
import { InputError } from '../errors.ts';
import { readGuide } from '../guide_file.ts';
import { checkGuide, type CameraDataStep } from '../joins/camera_data.ts';
import { BUILDER_ROOT, loadProject, matrixFileOf, registryRow } from '../joins/project.ts';
import { takePluginsOption } from '../plugins.ts';
import { configureProjects } from '../project_files.ts';
import { cameraVerdict, type CameraVerdict, type CameraVerdictIssue } from './camera_contract.ts';

export interface CameraFloors { minFrameMm?: number | null; allowTight?: readonly string[]; minMoverShare?: number | null; moverStage?: string | null }
export interface CameraReport { dataset: string; guide: string; rev: number; builds: number; minMoverShare: number | null; verdict: CameraVerdict; steps: CameraDataStep[] }

const named = (text: string, ...names: string[]): boolean => names.some(name => name.toLowerCase() === text.toLowerCase());

export function selectPages(guide: Guide, stage: string | null, step: string | null): ReadonlySet<string> {
  if (stage === null) {
    if (step !== null) throw new InputError('--step needs --stage');
    return new Set(guide.pages.map(({ id }) => id));
  }
  const at = guide.stages.findIndex(({ id, label }) => named(stage, id, label));
  if (at < 0) throw new InputError(`no stage ${stage}: ${guide.stages.map(({ label }) => label).join(', ')}`);
  const pages = guide.pages.filter(page => page.stage === at), own = step === null ? pages : pages.filter(({ id, title }, i) => String(i + 1) === step || named(step, id, title));
  if (!own.length) throw new InputError(`no step ${String(step)} in ${stage}`);
  return new Set(own.map(({ id }) => id));
}

export function floorIssues(guide: Guide, steps: readonly CameraDataStep[], { minFrameMm = null, allowTight = [], minMoverShare = null }: CameraFloors): CameraVerdictIssue[] {
  const pages = new Map(guide.pages.map(page => [page.id, page])), allowed = new Set(allowTight);
  return steps.flatMap(({ key, join, played }) => played.flatMap(({ configs, frameMm, movers, aim }): CameraVerdictIssue[] => [
    ...(minFrameMm !== null && pages.get(key)?.focus !== undefined && aim.parts && !allowed.has(key) && frameMm < minFrameMm ? [{ kind: 'frame-too-tight', step: key, join, configs, frameMm }] : []),
    ...(minMoverShare !== null && movers && movers.share < minMoverShare ? [{ kind: 'mover-too-small', step: key, join, configs, share: movers.share }] : []),
  ]));
}

export async function checkCameras(dataset: string, options: CameraFloors & { sequence?: string | null; config?: Readonly<Record<string, string>>; stage?: string | null; step?: string | null } = {}): Promise<CameraReport> {
  if (!Object.hasOwn(datasetRows(BUILDER_ROOT, { includeLocal: true }), dataset)) throw new InputError(`no project ${dataset}: ${Object.keys(datasetRows(BUILDER_ROOT, { includeLocal: true })).sort().join(', ')}`);
  const file = options.sequence ? path.resolve(options.sequence) : datasetDocument(BUILDER_ROOT, dataset, 'sequence'), guide = readGuide(fs.readFileSync(file, 'utf8'), file), project = await loadProject(dataset);
  const matrix = JSON.parse(fs.readFileSync(matrixFileOf(registryRow(dataset)), 'utf8')) as Parameters<typeof parseConfigCode>[0], axes = matrixAxes(matrix).map(({ id }) => id), wanted = Object.entries(options.config ?? {});
  for (const [axis] of wanted) if (!axes.includes(axis)) throw new InputError(`no option ${axis}: ${axes.join(', ')}`);
  const pages = selectPages(guide, options.stage ?? null, options.step ?? null), calibrating = options.moverStage ? selectPages(guide, options.moverStage, null) : null;
  const { codes, steps } = await checkGuide(project, guide, all => {
    const own = all.filter(code => { const config = parseConfigCode(matrix, code) ?? {}; applySizeKeys(matrix, config, null); return wanted.every(([axis, value]) => config[axis] === value); });
    if (!own.length) throw new InputError('no build has these options');
    return { codes: own, keys: new Set([...pages, ...calibrating ?? []]) };
  });
  const checked = steps.filter(({ key }) => pages.has(key)), shares = steps.filter(({ key }) => calibrating?.has(key)).flatMap(({ played }) => played.flatMap(({ movers }) => movers?.share ? [movers.share] : [])), minMoverShare = options.minMoverShare ?? (shares.length ? Math.min(...shares) : null);
  if (calibrating && !shares.length) throw new InputError(`nothing moves in ${String(options.moverStage)}`);
  const verdict = cameraVerdict(checked, undefined, Infinity), floors = floorIssues(guide, checked, { ...options, minMoverShare });
  for (const issue of floors) {
    const row = verdict.steps.find(({ step, configs }) => step === issue.step && configs === issue.configs);
    verdict.examples.push(issue);
    verdict.problemCounts[issue.kind] = (verdict.problemCounts[issue.kind] ?? 0) + 1;
    if (row) Object.assign(row, { verdict: 'fail', problems: { ...row.problems, [issue.kind]: 1 } });
  }
  return { dataset, guide: file, rev: guide.rev, builds: codes.length, minMoverShare, verdict: floors.length ? { ...verdict, verdict: 'fail' } : verdict, steps: checked };
}

const countText = (counts: Record<string, number>): string => Object.entries(counts).sort(([a], [b]) => a < b ? -1 : 1).map(([kind, n]) => `${kind} ${n}`).join(', ') || 'none';
const issueText = ({ kind, step, configs, view, part, at, share, frameMm, by, why }: CameraVerdictIssue): string =>
  [`  ${kind} ${step}`, at, part, share === undefined ? null : `${Number((share * 100).toPrecision(2))}%`, frameMm === undefined ? null : `${frameMm} mm`, by?.length ? `behind ${by.join(', ')}` : null, view ? `(${view})` : null, why, `in ${configs.length} build${configs.length === 1 ? '' : 's'}, such as ${configs[0] ?? ''}`].filter(Boolean).join(' ');

export function cameraSummary({ dataset, rev, builds, minMoverShare, verdict, steps }: CameraReport): string {
  const problems = bounded(verdict.examples), lint = bounded(verdict.lint), failing = bounded([...new Set(verdict.steps.filter(row => row.verdict === 'fail').map(({ step }) => step))], STEP_LIMIT);
  return [
    `${dataset} revision ${rev}: ${steps.length} pages in ${builds} build${builds === 1 ? '' : 's'}, ${verdict.verdict}`, ...(minMoverShare === null ? [] : [`smallest allowed moving part: ${minMoverShare} of the frame`]),
    `problems: ${countText(verdict.problemCounts)}`, ...problems.items.map(issueText), ...(problems.more ? [`  and ${problems.more} more (--full writes every one)`] : []),
    `hints: ${countText(verdict.lintCounts)}`, ...lint.items.map(issueText), ...(lint.more ? [`  and ${lint.more} more (--full writes every one)`] : []),
    ...(failing.items.length ? [`pages with a problem: ${failing.items.join(', ')}${failing.more ? ` and ${failing.more} more` : ''}`] : []),
  ].join('\n');
}

const parser = (): CliParser => new CliParser('check_camera_frames.ts', 'Check every camera of a guide on the pictures its reader sees.')
  .option('--dataset', { help: 'the project' }).option('--projects', { action: 'append', help: 'project folder or root (repeatable)' }).option('--plugins', { action: 'append', help: 'plugin folder (repeatable)' })
  .option('--sequence', { help: 'another guide file of the project' }).option('--config', { action: 'append', help: 'only builds with AXIS=VALUE (repeatable), every build by default' })
  .option('--stage', { help: 'one stage, by id or label' }).option('--step', { help: 'one step of the stage, by number, id or title' })
  .option('--min-frame-mm', { type: 'float', help: 'report a named aim framed tighter than this' }).option('--allow-tight', { action: 'append', help: 'steps that may be tighter, separated by commas' })
  .option('--legibility-floor', { type: 'float', help: 'report moving parts smaller than this share of the frame' }).option('--legibility-stage', { help: 'take that share from the smallest moving part of this stage' })
  .option('--format', { choices: ['human', 'json'], default: 'human' }).option('--full', { action: 'store_true', help: 'also write every measure of every page' }).option('--json-out', { help: 'where --full writes, inside the ephemeral root' }).option('--full-cap-mb', { type: 'float' })
  .option('--fail-on-findings', { action: 'store_true' });

export async function main(argv: string[]): Promise<number> {
  const args = parser().parse(takePluginsOption(argv)), text = (key: string): string | null => args[key] === null ? null : String(args[key]);
  try {
    if ((args.projects as string[]).length) configureProjects(args.projects as string[]);
    if (!args.dataset) throw new InputError(`--dataset is required: ${Object.keys(datasetRows(BUILDER_ROOT, { includeLocal: true })).sort().join(', ')}`);
    const config = Object.fromEntries((args.config as string[]).map(item => { const at = item.indexOf('='); if (at < 1) throw new InputError('--config needs AXIS=VALUE'); return [item.slice(0, at), item.slice(at + 1)]; })), floors = [args.min_frame_mm, args.legibility_floor] as (number | null)[];
    if (Object.keys(config).length < (args.config as string[]).length) throw new InputError('--config names each option once');
    if (floors.some(floor => floor !== null && floor <= 0)) throw new InputError('a floor is more than 0');
    if (floors[1] !== null && args.legibility_stage) throw new InputError('--legibility-floor or --legibility-stage, not both');
    const report = await checkCameras(String(args.dataset), {
      sequence: text('sequence'), config, stage: text('stage'), step: text('step'), minFrameMm: args.min_frame_mm as number | null, allowTight: (args.allow_tight as string[]).flatMap(item => item.split(',').map(key => key.trim())),
      minMoverShare: args.legibility_floor as number | null, moverStage: text('legibility_stage'),
    });
    const full = args.full || args.json_out ? fullOutputPath(text('json_out'), 'camera-frames', 'camera-frames.json', process.env, [BUILDER_ROOT]) : null, bytes = full ? writeCappedJson(full, fullOutputCap(args.full_cap_mb), report) : 0, { steps: _steps, ...short } = report;
    console.log(args.format === 'json' ? JSON.stringify({ ...short, verdict: { ...short.verdict, steps: bounded(short.verdict.steps.filter(row => row.verdict === 'fail'), STEP_LIMIT).items, examples: bounded(short.verdict.examples).items, lint: bounded(short.verdict.lint).items }, ...(full ? { full: { path: full, bytes } } : {}) }, null, 1) : cameraSummary(report) + (full ? `\nevery measure: ${full} (${bytes} bytes, single-use: delete it after reading)` : ''));
    return args.fail_on_findings && report.verdict.verdict === 'fail' ? 1 : 0;
  } catch (error) {
    if (!(error instanceof InputError || error instanceof FullOutputError)) throw error;
    process.stderr.write(`check_camera_frames.ts: ${error.message}\n`);
    return 2;
  }
}

runCli(import.meta.url, main);
