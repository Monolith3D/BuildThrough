import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CliParser, runCli } from '../server/cli_args.ts';
import { TRUNK_REF } from './trunk.ts';
import { BUILDER_FILES, DATA_DIR, PRIVATE_DIR, configureProjects, projectCheckFile, projectFolders, projectsRoots } from '../server/project_files.ts';
import { LEGACY_BRAND_OPTION_ERROR, THEME_DOCUMENT, THEMES_ROOT, hasLegacyBrandOption, isThemeName } from '../server/theme.ts';
import { releasedProjectFolders } from './site.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
const PINS_FORMAT = 'monolith-pinned-guides-v1';
const COMMIT_STAMPED = new Set(['builder-version.json', 'bundle-manifest.json']);
const SHOWN = 3;

type Json = Record<string, unknown>;
export interface Anchor { dataset: string; store: string; approved?: boolean; unapprovedStages?: string[] }
interface StepRecord { key: string; title: string; stage: string; parts: string[]; motion: string[]; sha: string; fields: Record<string, string> }
interface Pin { head: string; graphRev: number; sequenceSha256: string; reportSha256: string; steps: number; records: StepRecord[]; configurations: Record<string, string[]>; seq: Record<string, string> }
export interface PinsFile { format: string; anchors: Record<string, Anchor>; pins: Record<string, Pin> }
interface Finding { approved: boolean; lines: string[] }

export const sha256 = (data: string | Buffer): string => crypto.createHash('sha256').update(data).digest('hex');
const short = (value: unknown, n = 160): string => { const text = typeof value === 'string' ? value : JSON.stringify(value) ?? 'undefined'; return text.length > n ? `${text.slice(0, n)}...` : text; };
const git = (...args: string[]): string => {
  const r = spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`);
  return r.stdout.trim();
};

export function run(command: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const [file = '', ...args] = command;
  const r = spawnSync(file, args, { cwd: options.cwd ?? ROOT, env: options.env ?? process.env, encoding: 'utf8', maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`${command.slice(0, 3).join(' ')} failed (${String(r.status ?? r.signal)}):\n${(r.stderr || r.stdout).trim().split('\n').slice(-15).join('\n')}`);
  return r.stdout;
}

export function stepRecords(doc: Json): StepRecord[] {
  const seq = (doc['seq'] ?? {}) as Json;
  const segments = new Map<string, Json[]>();
  for (const timeline of Object.values((seq['stageTimelines'] ?? {}) as Record<string, Json>)) {
    for (const segment of (timeline['segments'] ?? []) as Json[]) {
      const key = String(segment['stepKey'] ?? '');
      if (key) segments.set(key, [...(segments.get(key) ?? []), segment]);
    }
  }
  return ((seq['steps'] ?? []) as Json[]).map(step => {
    const key = String(step['key'] ?? '');
    const own = segments.get(key) ?? [];
    const parts = new Set<string>(), motion: string[] = [];
    for (const segment of own) {
      for (const visibility of [(segment['bridgeBefore'] as Json | undefined)?.['visibility'], segment['visibility']] as (Json | undefined)[]) {
        for (const target of (visibility?.['reveal'] ?? []) as string[]) parts.add(target);
      }
      for (const track of (segment['tracks'] ?? []) as Json[]) {
        parts.add(String(track['target']));
        motion.push(`${String(track['target'])} ${String(track['channel'])} ${JSON.stringify(track['from'])} -> ${JSON.stringify(track['to'])} at ${String(track['startMs'])}+${String(track['durationMs'])}`);
      }
    }
    const fields: Record<string, string> = {};
    for (const [field, value] of Object.entries(step)) fields[field] = sha256(JSON.stringify(value)).slice(0, 16);
    own.forEach((segment, i) => { for (const [field, value] of Object.entries(segment)) fields[`segment ${i + 1} ${field}`] = sha256(JSON.stringify(value)).slice(0, 16); });
    return { key, title: String(step['title'] ?? ''), stage: String(step['stageId'] ?? ''), parts: [...parts].sort(), motion, sha: sha256(JSON.stringify([step, own])), fields };
  });
}

export function configurationLists(records: StepRecord[], reportSteps: Json[]): Record<string, string[]> {
  const families = new Map(reportSteps.map(step => [String(step['key']), (step['families'] ?? []) as string[]]));
  const all = [...new Set(reportSteps.flatMap(step => (step['families'] ?? []) as string[]))].sort();
  if (!all.length) return { all: records.map(record => record.key) };
  const lists: Record<string, string[]> = Object.fromEntries(all.map(family => [family, []]));
  let current: string[] = all;
  for (const record of records) {
    const own = families.get(record.key);
    if (own) current = own.length ? own : all;
    for (const family of current) lists[family]?.push(record.key);
  }
  return lists;
}

function seqParts(doc: Json): Record<string, string> {
  const seq = (doc['seq'] ?? {}) as Json, out: Record<string, string> = {};
  for (const [key, value] of Object.entries(seq)) {
    if (key === 'steps') continue;
    if (key === 'stageTimelines') {
      for (const [stage, timeline] of Object.entries(value as Record<string, Json>)) out[`stageTimelines.${stage}`] = sha256(JSON.stringify({ ...timeline, segments: undefined }));
    } else out[key] = sha256(JSON.stringify(value));
  }
  return out;
}

export function pinOf(head: string, graphRev: number, sequence: Buffer, report: Buffer, reportSteps: Json[]): Pin {
  const doc = JSON.parse(sequence.toString('utf8')) as Json;
  const records = stepRecords(doc);
  return { head, graphRev, sequenceSha256: sha256(sequence), reportSha256: sha256(report), steps: records.length, records, configurations: configurationLists(records, reportSteps), seq: seqParts(doc) };
}

export function scratchStore(anchor: Anchor, scratch: string): string {
  const store = path.join(scratch, 'store'), state = path.join(store, '.state');
  fs.mkdirSync(state, { recursive: true });
  fs.cpSync(path.join(anchor.store, anchor.dataset), path.join(store, anchor.dataset), { recursive: true });
  const source = path.join(anchor.store, '.state');
  if (fs.existsSync(source)) for (const entry of fs.readdirSync(source)) if (entry.startsWith(`${anchor.dataset}.`)) fs.cpSync(path.join(source, entry), path.join(state, entry), { recursive: true });
  return store;
}

export function projectFoldersAt(site?: string | null): string[] {
  return projectsRoots().length ? projectsRoots() : releasedProjectFolders(site);
}

function releasedFolderOf(dataset: string, folders: readonly string[] = projectFoldersAt()): string | null {
  try {
    return projectFolders(folders).find(project => project.id === dataset)?.folder ?? null;
  } catch {
    return null;
  }
}

function registryHas(file: string, dataset: string): boolean {
  if (!fs.existsSync(file)) return false;
  const datasets = (JSON.parse(fs.readFileSync(file, 'utf8')) as { datasets?: Json }).datasets ?? {};
  return Object.prototype.hasOwnProperty.call(datasets, dataset);
}

function compileAnchor(name: string, anchor: Anchor, head: string): Pin {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `pinned-${name}-`));
  try {
    const store = scratchStore(anchor, scratch);
    const folder = registryHas(path.join(ROOT, BUILDER_FILES.localRegistry), anchor.dataset) ? null : releasedFolderOf(anchor.dataset);
    const projects = folder ? ['--projects', folder] : [];
    const answer = JSON.parse(run([process.execPath, 'scripts/joins.ts', ...projects, JSON.stringify({ op: 'compile', dataset: anchor.dataset, report: 'full' })], { env: { ...process.env, JOINS_STORE_DIR: store } })) as Json;
    if (answer['ok'] !== true) throw new Error(`${name}: compile refused: ${short(answer['problems'] ?? answer, 600)}`);
    const written = (file: string): Buffer => fs.readFileSync(path.join(store, anchor.dataset, file));
    return pinOf(head, Number(answer['rev']), written('sequence.json'), written('compile-report.json'), (answer['steps'] ?? []) as Json[]);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

const isApproved = (anchor: Anchor, stage: string): boolean => anchor.approved !== false && !(anchor.unapprovedStages ?? []).includes(stage);

function describeStep(label: string, record: StepRecord | undefined): string {
  return record ? `${label} ${record.key} "${record.title}" (${record.stage}, ${record.parts.length} parts, ${record.motion.length} moves)` : `${label} (none)`;
}

function stepDifference(before: StepRecord | undefined, after: StepRecord | undefined): string[] {
  const lines = [describeStep('was', before), describeStep('now', after)];
  if (!before || !after) return lines;
  const gone = before.parts.filter(p => !after.parts.includes(p)), added = after.parts.filter(p => !before.parts.includes(p));
  if (gone.length || added.length) lines.push(`parts: -[${gone.slice(0, 8).join(', ')}] +[${added.slice(0, 8).join(', ')}]`);
  const lost = before.motion.filter(m => !after.motion.includes(m)), moved = after.motion.filter(m => !before.motion.includes(m));
  for (const m of lost.slice(0, 4)) lines.push(`motion - ${m}`);
  for (const m of moved.slice(0, 4)) lines.push(`motion + ${m}`);
  const changed = [...new Set([...Object.keys(before.fields), ...Object.keys(after.fields)])].filter(f => before.fields[f] !== after.fields[f]);
  if (lines.length === 2 || changed.length) lines.push(`changed fields: ${changed.join(', ')}`);
  return lines;
}

export function compareGuide(anchor: Anchor, pin: Pin, now: Pin): Finding[] {
  const findings: Finding[] = [];
  if (pin.sequenceSha256 === now.sequenceSha256 && pin.reportSha256 === now.reportSha256) return findings;
  const before = new Map(pin.records.map(r => [r.key, r])), after = new Map(now.records.map(r => [r.key, r]));
  const approvedStep = (key: string | undefined): boolean => [before.get(key ?? '')?.stage, after.get(key ?? '')?.stage].some(stage => stage !== undefined && isApproved(anchor, stage));
  const configurations = [...new Set([...Object.keys(pin.configurations), ...Object.keys(now.configurations)])].sort();
  let shown = 0, approvedConfigs = 0, otherConfigs = 0;
  for (const configuration of configurations) {
    const was = pin.configurations[configuration] ?? [], is = now.configurations[configuration] ?? [];
    const differing: number[] = [];
    for (let at = 0; at < Math.max(was.length, is.length); at++) {
      if (was[at] !== is[at] || before.get(was[at] ?? '')?.sha !== after.get(is[at] ?? '')?.sha) differing.push(at);
    }
    if (!differing.length) continue;
    const changed = (key: string): boolean => before.get(key)?.sha !== after.get(key)?.sha;
    const approvedKey = [...new Set([...was, ...is])].find(key => approvedStep(key) && changed(key));
    const reordered = was.filter(key => approvedStep(key)).join('\n') !== is.filter(key => approvedStep(key)).join('\n');
    const approved = approvedKey !== undefined || reordered;
    if (approved) approvedConfigs++; else otherConfigs++;
    if (shown++ >= SHOWN) continue;
    const at = differing[0] ?? 0;
    const lines = [`configuration ${configuration}: ${differing.length} differing positions of ${was.length} -> ${is.length}`, `  step ${at + 1}:`, ...stepDifference(before.get(was[at] ?? ''), after.get(is[at] ?? '')).map(l => `    ${l}`)];
    if (approvedKey !== undefined && approvedKey !== was[at] && approvedKey !== is[at]) lines.push(`  approved step ${approvedKey}:`, ...stepDifference(before.get(approvedKey), after.get(approvedKey)).map(l => `    ${l}`));
    else if (approvedKey === undefined && reordered) lines.push('  the approved steps play in another order');
    findings.push({ approved, lines });
  }
  if (approvedConfigs + otherConfigs > SHOWN) findings.push({ approved: approvedConfigs > 0, lines: [`${approvedConfigs + otherConfigs} configurations differ (${approvedConfigs} in approved content), the first ${SHOWN} shown`] });
  const parts = [...new Set([...Object.keys(pin.seq), ...Object.keys(now.seq)])].filter(k => pin.seq[k] !== now.seq[k]);
  for (const part of parts) {
    const stage = part.startsWith('stageTimelines.') ? part.slice('stageTimelines.'.length) : '';
    findings.push({ approved: anchor.approved !== false && (!stage || isApproved(anchor, stage)), lines: [`sequence ${part} differs${stage ? ' (its entry state, outside the steps)' : ''}`] });
  }
  if (!findings.length && pin.sequenceSha256 !== now.sequenceSha256) findings.push({ approved: anchor.approved !== false, lines: ['sequence bytes differ with the same steps and parts: its document format or key order changed'] });
  if (pin.reportSha256 !== now.reportSha256) findings.push({ approved: false, lines: [`compile report differs (${pin.reportSha256.slice(0, 12)} -> ${now.reportSha256.slice(0, 12)}): its findings or counts changed`] });
  return findings;
}

function bundleFiles(dir: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const walk = (at: string): void => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.set(path.relative(dir, full).split(path.sep).join('/'), fs.readFileSync(full));
    }
  };
  walk(dir);
  return files;
}

export function firstJsonDifference(a: unknown, b: unknown, at = ''): string | null {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    for (const key of keys) {
      const found = firstJsonDifference((a as Json)[key], (b as Json)[key], `${at}/${key}`);
      if (found) return found;
    }
  }
  return `${at || '/'}: ${short(a)} -> ${short(b)}`;
}

function packageAt(root: string, out: string, folders: readonly string[], theme: string | null): Map<string, Buffer> {
  const themeArgs = theme && (isThemeName(theme) ? fs.existsSync(path.join(root, THEMES_ROOT, theme, THEME_DOCUMENT)) : fs.existsSync(path.join(theme, THEME_DOCUMENT)))
    ? ['--theme', theme]
    : [];
  const projects = folders.flatMap(folder => ['--projects', folder]);
  run([process.execPath, 'pipeline/package_builder_deploy.ts', '--out', out, ...themeArgs, ...projects], { cwd: root });
  return bundleFiles(out);
}

const HASH = /[0-9a-f]{64}/g;
const logical = (file: string): string => file.replace(/(^|\/)_runtime\/[0-9a-f]{64}\//, '$1_runtime/*/').replace(/\.[0-9a-f]{64}\./g, '.*.');

function repoRelativeDirs(folders: readonly string[], prefix: string): string[] {
  const top = git('rev-parse', '--show-toplevel');
  const dirs: string[] = [];
  for (const folder of folders) {
    const rel = path.relative(top, path.resolve(folder)).split(path.sep).join('/');
    if (rel && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel) && rel !== prefix && !rel.startsWith(`${prefix}/`)) dirs.push(rel);
  }
  return [...new Set(dirs)];
}

function foldersAtCheckout(checkoutTop: string, folders: readonly string[]): string[] {
  const top = git('rev-parse', '--show-toplevel');
  return folders.map(folder => {
    const rel = path.relative(top, path.resolve(folder)).split(path.sep).join('/');
    if (rel && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const candidate = path.join(checkoutTop, ...rel.split('/'));
      if (fs.existsSync(candidate)) return candidate;
    }
    return folder;
  });
}

function conePatterns(dirs: readonly string[]): string {
  const lines = new Set<string>(['/*', '!/*/']);
  const parents = new Set<string>();
  for (const dir of dirs) {
    const parts = dir.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) parents.add(parts.slice(0, i).join('/'));
  }
  for (const parent of [...parents].sort()) {
    lines.add(`/${parent}/`);
    lines.add(`!/${parent}/*/`);
  }
  for (const dir of [...new Set(dirs)].sort()) lines.add(`/${dir}/`);
  return [...lines].join('\n') + '\n';
}

export function atBase<T>(base: string, scratch: string, work: (checkout: string) => T, folders: readonly string[] = []): T {
  const checkout = path.join(scratch, 'base');
  const prefix = git('rev-parse', '--show-prefix').replace(/\/$/, '');
  try {
    if (!prefix) run(['git', 'worktree', 'add', '--detach', '--quiet', checkout, base]);
    else {
      run(['git', 'worktree', 'add', '--detach', '--quiet', '--no-checkout', checkout, base]);
      const patterns = path.resolve(checkout, run(['git', '-C', checkout, 'rev-parse', '--git-path', 'info/sparse-checkout']).trim());
      fs.mkdirSync(path.dirname(patterns), { recursive: true });
      fs.writeFileSync(patterns, conePatterns([prefix, ...repoRelativeDirs(folders, prefix)]));
      run(['git', '-c', 'core.sparseCheckout=true', '-c', 'core.sparseCheckoutCone=true', '-C', checkout, 'read-tree', '-mu', 'HEAD']);
    }
    const builder = path.join(checkout, prefix);
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(builder, 'node_modules'));
    return work(builder);
  } finally {
    spawnSync('git', ['-C', ROOT, 'worktree', 'remove', '--force', checkout]);
  }
}

function compareBundles(base: string, folders: readonly string[], theme: string | null): Finding[] {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-bundles-'));
  try {
    return atBase(base, scratch, checkout => {
      const byName = (files: Map<string, Buffer>): Map<string, Buffer> => new Map([...files].map(([file, bytes]) => [logical(file), bytes]));
      const baseFolders = foldersAtCheckout(path.join(scratch, 'base'), folders);
      const was = byName(packageAt(checkout, path.join(scratch, 'was'), baseFolders, theme)), is = byName(packageAt(ROOT, path.join(scratch, 'is'), folders, theme));
      const findings: Finding[] = [], runtime: string[] = [];
      for (const file of [...new Set([...was.keys(), ...is.keys()])].sort()) {
        if (COMMIT_STAMPED.has(path.posix.basename(file))) continue;
        const a = was.get(file), b = is.get(file);
        if (!file.startsWith(DATA_DIR)) {
          const masked = (bytes: Buffer | undefined): string | undefined => bytes?.toString('latin1').replace(HASH, '#');
          if (masked(a) !== masked(b)) runtime.push(file);
          continue;
        }
        if (a && b && a.equals(b)) continue;
        const lines = [`bundle ${file}: ${!a ? 'added' : !b ? 'removed' : 'differs'}`];
        if (a && b && file.endsWith('.json')) {
          const before = JSON.parse(a.toString('utf8')) as Json, after = JSON.parse(b.toString('utf8')) as Json;
          if (Array.isArray((before['seq'] as Json | undefined)?.['steps'])) {
            const old = stepRecords(before), fresh = stepRecords(after);
            let at = 0;
            while (at < Math.max(old.length, fresh.length) && old[at]?.sha === fresh[at]?.sha) at++;
            if (at < Math.max(old.length, fresh.length)) lines.push(`  step ${at + 1} of ${old.length} -> ${fresh.length}:`, ...stepDifference(old[at], fresh[at]).map(l => `    ${l}`));
          }
          const first = firstJsonDifference(before, after);
          if (first) lines.push(`  ${first}`);
        }
        findings.push({ approved: true, lines });
      }
      if (runtime.length) findings.push({ approved: false, lines: [`Builder runtime code differs in ${runtime.length} files (a code change, not guide data): ${runtime.slice(0, 6).join(', ')}${runtime.length > 6 ? ', ...' : ''}`] });
      return findings;
    }, folders);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export function readPins(file: string): PinsFile | null {
  if (!fs.existsSync(file)) return null;
  const pins = JSON.parse(fs.readFileSync(file, 'utf8')) as PinsFile;
  if (pins.format !== PINS_FORMAT || !pins.anchors) throw new Error(`${file} is not a ${PINS_FORMAT} file`);
  pins.pins ??= {};
  return pins;
}

export function compilable(anchor: Anchor): string | null {
  if (!fs.existsSync(path.join(anchor.store, anchor.dataset, 'graph.json'))) return `its store has no ${anchor.dataset} graph`;
  const known = registryHas(path.join(ROOT, BUILDER_FILES.registry), anchor.dataset)
    || registryHas(path.join(ROOT, BUILDER_FILES.localRegistry), anchor.dataset)
    || releasedFolderOf(anchor.dataset) !== null;
  return known ? null : `dataset ${anchor.dataset} is in no registry or released project folder here (the private registry ${BUILDER_FILES.localRegistry} and ${PRIVATE_DIR} are absent)`;
}

function print(title: string, findings: Finding[]): void {
  if (!findings.length) { console.log(`${title}: identical`); return; }
  const red = findings.filter(f => f.approved).length;
  console.log(`${title}: ${red ? `REGRESSION in approved content (${red})` : 'changed in unapproved content only, to look at'}`);
  for (const finding of findings) console.log(finding.lines.map((line, i) => `  ${i ? ' ' : finding.approved ? '!' : '?'} ${line}`).join('\n'));
}

export function main(argv: string[]): number {
  const parser = new CliParser('pinned_guides.ts', 'Compare compiled and packaged guides with their pins.');
  parser.positional('command', { choices: ['record', 'check'] });
  parser.option('--projects', { action: 'append', help: 'project folder or root (repeatable)' });
  parser.option('--site', { help: 'site profile naming local project folders' });
  parser.option('--theme', { help: 'theme name or folder path worn when comparing bundles' });
  parser.option('--pins', { help: 'explicit pins file (default: each project folder)' });
  parser.option('--only', { help: 'one anchor, or bundles' });
  parser.option('--base', { default: TRUNK_REF, help: 'the ref whose packaged bundles check compares with' });
  if (hasLegacyBrandOption(argv)) {
    process.stderr.write(`${parser.usage()}\npinned_guides.ts: error: ${LEGACY_BRAND_OPTION_ERROR}\n`);
    return 2;
  }
  const args = parser.parse(argv);
  const previousProjects = projectsRoots();
  if ((args.projects as string[] | null)?.length) configureProjects(args.projects as string[]);
  try {
    const command = String(args.command), only = args.only as string | null;
    const site = args.site ? path.resolve(String(args.site)) : null;
    const rawTheme = args.theme ? String(args.theme) : null;
    const theme = rawTheme ? (isThemeName(rawTheme) ? rawTheme : path.resolve(rawTheme)) : null;
    const folders = projectFoldersAt(site);
    const explicitPins = args.pins ? path.resolve(String(args.pins)) : null;
    if (!explicitPins && !folders.length) {
      console.log('pinned guides: skipped, no project folders given (pass --projects, --site or set BUILDER_RELEASED_PROJECTS)');
      return 0;
    }
    const head = git('rev-parse', 'HEAD') + (git('status', '--porcelain', '--untracked-files=no') ? '+dirty' : '');
    const files = explicitPins ? [explicitPins] : projectFolders(folders).map(project => projectCheckFile(project.folder, 'pinnedGuides')).filter(file => fs.existsSync(file));
    const loaded = files.flatMap(file => { const found = readPins(file); return found ? [{ file, pins: found }] : []; });
    let failed = false;
    if (!loaded.length) console.log(explicitPins ? `anchors: skipped, no pins file at ${path.relative(ROOT, explicitPins)}` : 'anchors: skipped, no pinned guides file in the given project folders');
    const entries = loaded.flatMap(({ file, pins }) => Object.entries(pins.anchors).map(([name, anchor]) => ({ file, pins, name, anchor })));
    if (only && only !== 'bundles' && !entries.some(entry => entry.name === only)) { console.log(`${only}: no such anchor`); return 2; }
    for (const { file, pins, name, anchor } of entries) {
      if (only && only !== name) continue;
      const why = compilable(anchor);
      if (why) { const fails = anchor.approved !== false; console.log(`${name}: ${fails ? 'FAILED' : 'skipped'}, ${why}`); failed ||= fails; continue; }
      const now = compileAnchor(name, anchor, head);
      if (command === 'record') {
        const latest = readPins(file) ?? pins;
        latest.pins[name] = now;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(latest, null, 1) + '\n');
        console.log(`${name}: pinned graph ${now.graphRev}, ${now.steps} steps, ${Object.keys(now.configurations).length} configurations, sequence ${now.sequenceSha256.slice(0, 16)}`);
        continue;
      }
      const pin = pins.pins[name];
      if (!pin) { console.log(`${name}: no pin, run record first`); failed = true; continue; }
      if (pin.graphRev !== now.graphRev) console.log(`${name}: its store moved from graph ${pin.graphRev} to ${now.graphRev}: pin a frozen copy`);
      const findings = compareGuide(anchor, pin, now);
      print(`${name} (graph ${now.graphRev}, pinned at ${pin.head.slice(0, 8)})`, findings);
      if (findings.some(f => f.approved)) failed = true;
    }
    if (command === 'check' && (!only || only === 'bundles') && folders.length) {
      const findings = compareBundles(String(args.base), folders, theme);
      print(`released bundles against ${String(args.base)}`, findings);
      if (findings.some(f => f.approved)) failed = true;
    }
    console.log(`${command} ${failed ? 'FAILED' : 'passed'}`);
    return failed ? 1 : 0;
  } finally {
    configureProjects(previousProjects);
  }
}

runCli(import.meta.url, main);
