import fs from 'node:fs';
import { registerHooks, type ResolveFnOutput, type ResolveHookContext } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { THREE_PACKAGE_DIR } from '../pipeline/three_package.ts';

const ROOT_URL = pathToFileURL(path.resolve(import.meta.dirname, '..') + path.sep).href;
const THREE_PACKAGE_URL = pathToFileURL(THREE_PACKAGE_DIR + path.sep).href;
const THREE_URL = pathToFileURL(path.join(THREE_PACKAGE_DIR, 'build', 'three.module.js')).href;
const APP_TAG_RE = /[?&]builderapp=([^&#]+)/;
const CORE_IMPORT_PREFIX = 'buildthrough/core/';

interface SharedState {
  filesOf: Map<string, Set<string>>;
  pluginRoots: Set<string>;
  hooked?: true;
}
declare global {
  var __builderModules: SharedState | undefined;
}
const shared: SharedState = globalThis.__builderModules ??= { filesOf: new Map(), pluginRoots: new Set() };

export function registerPluginRoots(roots: readonly string[]): void {
  for (const root of roots) shared.pluginRoots.add(pathToFileURL(path.resolve(root) + path.sep).href);
}

const bare = (url: string): string => url.replace(/[?#].*$/, '');
const isPluginUrl = (url: string): boolean => [...shared.pluginRoots].some(root => bare(url).startsWith(root));
const withTag = (url: string, tag: string): string => `${url}${url.includes('?') ? '&' : '?'}builderapp=${tag}`;

export const appModuleUrl = (file: string, tag: string): string => withTag(pathToFileURL(file).href, tag);
export const appTagOf = (url: string): string | null => APP_TAG_RE.exec(url)?.[1] ?? null;
export const appModuleFiles = (tag: string): string[] => [...shared.filesOf.get(tag) ?? []].sort();
export const forgetApp = (tag: string): void => { shared.filesOf.delete(tag); };

function resolveTagged(specifier: string, context: ResolveHookContext, nextResolve: (specifier: string, context?: Partial<ResolveHookContext>) => ResolveFnOutput): ResolveFnOutput {
  const parent = context.parentURL ?? '', tag = appTagOf(parent), answer = (url: string): ResolveFnOutput => ({ url: tag ? withTag(url, tag) : url, shortCircuit: true });
  if (specifier === 'three') return answer(THREE_URL);
  if (specifier.startsWith(CORE_IMPORT_PREFIX)) {
    const sub = specifier.slice(CORE_IMPORT_PREFIX.length);
    if (!sub || sub.includes('\\') || sub.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`invalid core import: ${specifier}`);
    return answer(new URL(`core/${sub}`, ROOT_URL).href);
  }
  if (specifier.startsWith('.') && specifier.endsWith('.js') && parent && isPluginUrl(parent)) {
    const own = new URL(specifier, bare(parent)), typed = own.href.slice(0, -3) + '.ts';
    if (!fs.existsSync(own) && isPluginUrl(typed) && fs.existsSync(new URL(typed)) && !fs.lstatSync(new URL(typed)).isSymbolicLink()) return answer(typed);
  }
  const result = nextResolve(specifier, context);
  return tag && (result.url.startsWith(ROOT_URL) || result.url.startsWith(THREE_PACKAGE_URL) || isPluginUrl(result.url)) && !appTagOf(result.url) ? { ...result, url: withTag(result.url, tag) } : result;
}

if (!shared.hooked) {
  shared.hooked = true;
  registerHooks({
    resolve: resolveTagged,
    load(url, context, nextLoad) {
      const result = nextLoad(url, context), tag = url.startsWith('file:') ? appTagOf(url) : null;
      if (tag) shared.filesOf.set(tag, (shared.filesOf.get(tag) ?? new Set()).add(fileURLToPath(bare(url))));
      return result;
    },
  });
}
