import http from 'node:http';
import path from 'node:path';
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { must } from './checked.ts';
import { errorText } from './errors.ts';
import { runtime } from './runtime.ts';

type App = typeof import('./studio_app.ts');
type ReloadReport = import('./studio_app.ts').ReloadReport;
type Dict = Record<string, unknown>;

const APP_DIR = path.resolve(import.meta.dirname, '..');
const APP_MODULE = path.join(APP_DIR, 'server', 'studio_app.ts');
const PROCESS_STARTED_AT = runtime().time();
export const COMPANION_PATH = '/.well-known/studio-companion';

const serverRoot = new URL('./', import.meta.url).href
const pipelineRoot = new URL('../pipeline/', import.meta.url).href
const shared = new Set(['app_host.ts', 'plugin_runtime.ts', 'browser_build.ts'].map(name => new URL(name, serverRoot).href))
const files = new Map<string, Set<string>>()
const forgetApp = (tag: string): void => { files.delete(tag) }
export const appModuleFiles = (tag: string): string[] => [...files.get(tag) ?? []].sort()
export function appModuleUrl(file: string, tag: string): string {
  const url = pathToFileURL(file)
  url.searchParams.set('builderapp', tag)
  return url.href
}

registerHooks({
  resolve(specifier, context, next) {
    const answer = next(specifier, context)
    const tag = context.parentURL && new URL(context.parentURL).searchParams.get('builderapp')
    if (!tag || shared.has(answer.url) || !(answer.url.startsWith(serverRoot) || answer.url.startsWith(pipelineRoot))) return answer
    const url = new URL(answer.url)
    url.searchParams.set('builderapp', tag)
    return { ...answer, url: url.href }
  },
  load(url, context, next) {
    const loaded = next(url, context)
    const tag = url.startsWith('file:') && new URL(url).searchParams.get('builderapp')
    if (tag) files.set(tag, (files.get(tag) ?? new Set()).add(fileURLToPath(url)))
    return loaded
  },
})

let generation = 0;
let currentTag = '';
let reloading: Promise<unknown> = Promise.resolve();
export const host = { app: null as App | null };
const loadedApp = (): App => must(host.app, 'the loaded Builder app');

async function importApp(): Promise<[App, string]> {
  const tag = String(++generation);
  try { return [await import(appModuleUrl(APP_MODULE, tag)) as App, tag]; }
  catch (error) {
    forgetApp(tag);
    throw error;
  }
}
export const appHostHooks = { importApp };

const relative = (file: string): string => path.relative(APP_DIR, file).replace(/\\/g, '/');
const errorLine = (error: unknown): string => `${error instanceof Error ? error.name : 'Error'}: ${errorText(error)}`;

export function reloadApp(): Promise<ReloadReport> {
  const run = reloading.then(async (): Promise<ReloadReport> => {
    const started = Date.now();
    const previous = loadedApp();
    const failed: Dict[] = [];
    let fresh: App | null = null;
    let tag = '';
    let mount: Dict | null = null;
    let mountError = '';
    try { [fresh, tag] = await appHostHooks.importApp(); }
    catch (error) { failed.push({ module: 'server/studio_app.ts', error: errorLine(error) }); }
    if (fresh !== null) {
      try { mount = fresh.adoptState(previous.exportState()); } catch (error) { mountError = errorLine(error); }
      if (!mountError) {
        try {
          await fresh.startExtensions(fresh.appState.extensionSpecs);
        } catch (error) {
          mountError = `extensions: ${errorLine(error)}`;
        }
      }
      if (!mountError) {
        const previousTag = currentTag;
        fresh.setReloader(reloadApp);
        previous.setReloader(null);
        host.app = fresh;
        currentTag = tag;
        void previous.close();
        if (previousTag && previousTag !== tag) forgetApp(previousTag);
      } else {
        void fresh.close();
        if (tag) forgetApp(tag);
      }
    }
    const live = loadedApp(), script = live.serveScriptState();
    return {
      ok: !failed.length && !mountError, reloaded: fresh !== null && !mountError ? appModuleFiles(tag).map(relative) : [], notLoaded: [], failed, rebound: [],
      dataRootRebound: mount !== null, dataRoot: mount !== null ? mount.dataRoot : live.appState.dataRoot, serveScript: script,
      serveRestartRequired: Boolean(script.changed), processStartedAt: live.appState.processStartedAt, durationMs: Math.round((Date.now() - started) * 10) / 10,
      note: 'serve.ts itself is this running process and was NOT reloaded: a change needs a real restart (a new server process).',
      ...(mountError ? { dataRootError: mountError } : {}),
    };
  });
  reloading = run.catch(() => undefined);
  return run;
}

export async function bind(hostName: string, port: number): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    if (request.method === 'GET' && request.url === COMPANION_PATH) {
      const address = server.address();
      const wildcard = address !== null && typeof address === 'object' && (address.address === '0.0.0.0' || address.address === '::');
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ service: 'studio-lan-companion', version: 1, readonly: loadedApp().appState.readonly, wildcard }));
      return;
    }
    void loadedApp().handle(request, response);
  });
  server.keepAliveTimeout = 5000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, hostName, () => {
      server.off('error', reject);
      resolve();
    });
  });
  loadedApp().appState.serverBound = true;
  return server;
}

export async function loadApp(): Promise<App> {
  const [app, tag] = await importApp();
  const previous = host.app;
  const previousTag = currentTag;
  app.appState.processStartedAt = PROCESS_STARTED_AT;
  app.setReloader(reloadApp);
  host.app = app;
  currentTag = tag;
  if (previous !== null && previous !== app) void previous.close();
  if (previousTag && previousTag !== tag) forgetApp(previousTag);
  return app;
}
