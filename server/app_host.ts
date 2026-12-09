import http from 'node:http';
import path from 'node:path';
import { appModuleFiles, appModuleUrl, forgetGraph } from './builder_contexts.ts';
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

let generation = 0;
let currentTag = '';
let reloading: Promise<unknown> = Promise.resolve();

export const host = {
  app: null as App | null,
};

function loadedApp(): App {
  return must(host.app, 'the loaded Builder app');
}

async function importApp(): Promise<[App, string]> {
  generation += 1;
  const tag = String(generation);
  try {
    return [await import(appModuleUrl(APP_MODULE, tag)) as App, tag];
  } catch (error) {
    forgetGraph('app.' + tag);
    throw error;
  }
}

export const appHostHooks = {
  importApp,
};

function relative(file: string): string {
  return path.relative(APP_DIR, file).replace(/\\/g, '/');
}

export function reloadApp(): Promise<ReloadReport> {
  const run = reloading.then(async (): Promise<ReloadReport> => {
    const started = Date.now();
    const previous = loadedApp();
    const failed: Dict[] = [];
    let fresh: App | null = null;
    let tag = '';
    try {
      [fresh, tag] = await appHostHooks.importApp();
    } catch (error) {
      failed.push({ module: 'server/studio_app.ts', error: `${error instanceof Error ? error.name : 'Error'}: ${errorText(error)}` });
    }
    let mount: Dict | null = null;
    let mountError = '';
    if (fresh !== null) {
      try {
        mount = fresh.adoptState(previous.exportState());
      } catch (error) {
        mountError = `${error instanceof Error ? error.name : 'Error'}: ${errorText(error)}`;
      }
    }
    if (fresh !== null && !mountError) {
      try {
        await fresh.startExtensions(fresh.appState.extensionSpecs);
      } catch (error) {
        mountError = `extensions: ${error instanceof Error ? error.name : 'Error'}: ${errorText(error)}`;
      }
    }
    if (fresh !== null && !mountError) {
      const previousTag = currentTag;
      fresh.setReloader(reloadApp);
      previous.setReloader(null);
      host.app = fresh;
      currentTag = tag;
      void previous.close();
      if (previousTag && previousTag !== tag) forgetGraph('app.' + previousTag);
    } else if (fresh !== null) {
      void fresh.close();
      if (tag) forgetGraph('app.' + tag);
    }
    const live = loadedApp();
    const script = live.serveScriptState();
    const report: ReloadReport = {
      ok: !failed.length && !mountError,
      reloaded: fresh !== null && !mountError ? appModuleFiles(tag).map(relative) : [],
      notLoaded: [],
      failed,
      rebound: [],
      dataRootRebound: mount !== null,
      dataRoot: mount !== null ? mount.dataRoot : live.appState.dataRoot,
      serveScript: script,
      serveRestartRequired: Boolean(script.changed),
      processStartedAt: live.appState.processStartedAt,
      durationMs: Math.round((Date.now() - started) * 10) / 10,
      note: 'serve.ts itself is this running process and was NOT reloaded: its socket, the CLI flags and the Wi-Fi companion keeper '
        + 'still come from the file as it was at processStartedAt. A serve.ts change needs a real restart (a new server process). '
        + 'The per-copy state of the extensions was discarded, exactly as a restart discards it.',
    };
    if (mountError) report.dataRootError = mountError;
    return report;
  });
  reloading = run.catch(() => undefined);
  return run;
}

export async function bind(hostName: string, port: number): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    if (request.method === 'GET' && request.url === COMPANION_PATH) {
      const state = loadedApp().appState;
      const address = server.address();
      const wildcard = address !== null && typeof address === 'object' && (address.address === '0.0.0.0' || address.address === '::');
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ service: 'studio-lan-companion', version: 1, readonly: state.readonly, wildcard }));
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
  app.appState.processStartedAt = PROCESS_STARTED_AT;
  app.setReloader(reloadApp);
  const previous = host.app;
  const previousTag = currentTag;
  host.app = app;
  currentTag = tag;
  if (previous !== null && previous !== app) void previous.close();
  if (previousTag && previousTag !== tag) forgetGraph('app.' + previousTag);
  return app;
}
