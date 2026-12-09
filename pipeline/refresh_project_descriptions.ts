import path from 'node:path';
import { CliParser, runCli } from '../server/cli_args.ts';
import { pathText, resolvePath, slashRelative } from '../server/files.ts';
import { isFilled, isObject, show, storedText } from '../server/json_value.ts';
import { codePointLength, splitLines, splitWords, trimText } from '../server/text.ts';
import { objectKeys, parse, setKey } from '../server/storage_json.ts';
import * as dsreg from './dataset_registry.ts';
import { saveRegistry } from './dataset_registry_write.ts';
import { builderFile } from '../server/project_files.ts';
import { must } from '../server/checked.ts';

type Dict = Record<string, unknown>;

const ROOT = resolvePath(path.join(import.meta.dirname, '..'));
export const refreshConfig = {
  ROOT,
  REGISTRY: builderFile(ROOT, 'registry'),
};
export const API = 'https://api.github.com/repos/';
const DESCRIPTION_MAX = 200;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export class SystemExit extends Error {}

export class HttpError extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`HTTP Error ${code}`);
    this.code = code;
  }
}

export class UrlError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`<urlopen error ${reason}>`);
    this.reason = reason;
  }
}

async function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'monolith-builder-package' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause;
    throw new UrlError(cause instanceof Error ? cause.message : error instanceof Error ? error.message : String(error));
  }
  if (!response.ok) throw new HttpError(response.status);
  return parse(await response.text());
}

export const refreshHooks = { fetchJson };

export async function fetchDescription(repo: string, timeout = 20.0): Promise<string> {
  const payload = await refreshHooks.fetchJson(API + repo, timeout * 1000);
  const raw = isObject(payload) ? payload.description : null;
  let text = trimText(isFilled(raw) ? storedText(raw) : '');
  text = splitWords(text).join(' ');
  if (codePointLength(text) > DESCRIPTION_MAX) {
    throw new SystemExit(`${repo}: description is ${codePointLength(text)} characters, over the ${DESCRIPTION_MAX} the tile allows:\n  ${text}`);
  }
  return text;
}

export const LICENSE_NAMES: Record<string, string> = {
  'Attribution-NonCommercial-ShareAlike 4.0 International': 'CC BY-NC-SA 4.0',
  'Attribution-ShareAlike 4.0 International': 'CC BY-SA 4.0',
  'Attribution 4.0 International': 'CC BY 4.0',
  'CERN Open Hardware Licence Version 2 - Strongly Reciprocal': 'CERN-OHL-S-2.0',
  'CERN Open Hardware Licence Version 2 - Weakly Reciprocal': 'CERN-OHL-W-2.0',
  'CERN Open Hardware Licence Version 2 - Permissive': 'CERN-OHL-P-2.0',
  'MIT License': 'MIT',
};

export async function fetchLicense(repo: string, timeout = 20.0): Promise<string> {
  const payload = await refreshHooks.fetchJson(API + repo + '/license', timeout * 1000);
  const content = isObject(payload) ? payload.content : null;
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(Buffer.from(isFilled(content) ? String(content) : '', 'base64'));
  const first = splitLines(text).map(line => trimText(line)).find(line => line) ?? '';
  const name = Object.prototype.hasOwnProperty.call(LICENSE_NAMES, first) ? LICENSE_NAMES[first] : undefined;
  if (name === undefined) {
    throw new SystemExit(`${repo}: unknown licence first line ${show(first)} - add it to LICENSE_NAMES`);
  }
  return name;
}

async function refresh(args: { apply: boolean; datasets: string[] }, print: (line: string) => void): Promise<number> {
  const { REGISTRY, ROOT: root } = refreshConfig;
  const [document, original] = dsreg.loadRegistrySnapshot(REGISTRY);
  const datasets = (isFilled(document.datasets) ? document.datasets : {}) as Record<string, Dict>;
  const wanted = new Set(args.datasets);
  const changed: [string, string, string, string][] = [];
  const skipped: string[] = [];

  for (const datasetId of objectKeys(datasets)) {
    const row = must(datasets[datasetId], `dataset row ${datasetId}`);
    if (wanted.size && !wanted.has(datasetId)) continue;
    const repo = trimText(isFilled(row.repo) ? storedText(row.repo) : '');
    if (!repo) {
      const description = row.description;
      skipped.push(`${datasetId}: no repo declared, keeping ${isFilled(description) ? (typeof description === 'string' ? show(description) : storedText(description)) : '(nothing)'}`);
      continue;
    }
    if (!REPO_RE.test(repo)) throw new SystemExit(`${datasetId}: repo ${show(repo)} is not owner/name`);
    let description: string;
    let licenseName: string;
    try {
      description = await fetchDescription(repo);
      licenseName = await fetchLicense(repo);
    } catch (error) {
      if (error instanceof HttpError) throw new SystemExit(`${datasetId}: GitHub answered ${error.code} for ${repo}`);
      if (error instanceof UrlError) throw new SystemExit(`${datasetId}: could not reach GitHub for ${repo}: ${error.reason}`);
      throw error;
    }
    const before = isFilled(row.description) ? storedText(row.description) : '';
    const beforeLicense = isFilled(row.repoLicense) ? storedText(row.repoLicense) : '';
    if (before === description && beforeLicense === licenseName) {
      skipped.push(`${datasetId}: unchanged (${show(description)}, ${licenseName})`);
      continue;
    }
    changed.push([datasetId, repo, before + ' / ' + beforeLicense, description + ' / ' + licenseName]);
    setKey(row, 'description', description);
    setKey(row, 'repoLicense', licenseName);
  }

  for (const line of skipped) print('  ' + line);
  for (const [datasetId, repo, before, after] of changed) print(`  ${datasetId} <- ${repo}\n      was ${show(before)}\n      now ${show(after)}`);

  if (!changed.length) {
    print('nothing to change');
    return 0;
  }
  if (!args.apply) {
    print(`\n${changed.length} description(s) would change - re-run with --apply`);
    return 0;
  }
  try {
    saveRegistry(document, original, REGISTRY);
  } catch (error) {
    if (error instanceof dsreg.DatasetRegistryError) throw new SystemExit(`registry changed or is invalid, refresh again: ${error.message}`);
    throw error;
  }
  print(`\nwrote ${pathText(slashRelative(REGISTRY, root))} (${changed.length} changed)`);
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const parser = new CliParser('refresh_project_descriptions.ts', 'Read each project\'s one-line description from its GitHub repository into the dataset registry.');
  parser.option('--apply', { action: 'store_true', help: 'write the registry (default: report only)' });
  parser.option('--dataset', { action: 'append', dest: 'datasets', help: 'only this dataset id (repeatable)' });
  const args = parser.parse(argv);
  try {
    return await refresh({ apply: Boolean(args.apply), datasets: args.datasets as string[] }, line => { process.stdout.write(line + '\n'); });
  } catch (error) {
    if (error instanceof SystemExit) {
      process.stderr.write(error.message + '\n');
      return 1;
    }
    throw error;
  }
}

runCli(import.meta.url, main);
