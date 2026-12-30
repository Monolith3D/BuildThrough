#!/usr/bin/env node
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { bind, host, loadApp } from '../server/app_host.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { errorText } from '../server/errors.ts';
import { specsFromEnv } from '../server/extensions.ts';
import { PROJECTS_ENV, configureProjects, projectsRoots } from '../server/project_files.ts';
import { PLUGINS_ENV, configurePlugins, pluginsRoots } from '../server/plugins.ts';
import { LEGACY_BRAND_OPTION_ERROR, hasLegacyBrandOption } from '../server/theme.ts';

type App = typeof import('../server/studio_app.ts');
type Dict = Record<string, unknown>;

export function lanAddresses(): string[] {
  const out = new Set<string>();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) if (entry.family === 'IPv4' && !entry.address.startsWith('127.')) out.add(entry.address);
  }
  return [...out].sort();
}

export const lanPreviewPort = (asked: unknown, readonly: boolean): number => readonly ? 0 : Math.max(0, Math.trunc(Number(asked ?? 0)));

export async function openLanPreview(port: number, localPort: number): Promise<{ server: http.Server | null; line: string }> {
  const occupied = `port :${port} is occupied by another listener`, unavailable = (why: string) => ({ server: null, line: `  wifi    companion unavailable: ${why}\n` });
  if (port === localPort) return unavailable(occupied);
  try {
    const server = await bind('0.0.0.0', port, true), hosts = lanAddresses();
    return { server, line: `  wifi    read-only companion ${(hosts.length ? hosts : ["<this machine's LAN address>"]).map(item => `http://${item}:${port}/builder.html`).join(', ')}\n` };
  } catch (error) {
    return unavailable((error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? occupied : errorText(error));
  }
}

export async function seedRevisionMarksOnStart(mode: { readonly: boolean }, dataRoot: string, appDir: string): Promise<string[]> {
  if (mode.readonly) return [];
  const lines: string[] = [];
  try {
    const { raised, skipped } = (await import('../server/joins/store.ts')).seedServedRevisionMarks(dataRoot, `serve ${dataRoot}`, appDir);
    if (raised.length) lines.push(`  revs    ${raised.map(r => `${r.dataset} ${r.before} -> ${r.mark}`).join(', ')}`);
    for (const skip of skipped) lines.push(`  revs    WARNING: skipped ${skip.file}: ${skip.why}`);
  } catch (error) { lines.push(`  revs    the project revision marks were not raised: ${errorText(error)}`); }
  return lines;
}

export function reachesNetwork(app: App, hostName: string): boolean {
  if (hostName === 'localhost') return false;
  try { return !app.isLoopback(hostName); } catch { return true; }
}

export async function main(argv: string[]): Promise<number> {
  const app = await loadApp();
  const parser = new CliParser('scripts/serve.ts', 'Serve the Builder.')
    .option('--port', { type: 'int', default: null })
    .option('--host', { default: '127.0.0.1', help: 'the address to listen on; any but loopback makes a read-only network preview of the projects' })
    .option('--readonly', { action: 'store_true', help: 'disable Builder write endpoints' })
    .option('--lan-readonly-port', { type: 'int', default: null, help: 'local authoring also opens a read-only network preview on 0.0.0.0:<port> for phones on the Wi-Fi (off unless given)' })
    .option('--extension', { action: 'append', help: 'a local extension module to load (repeatable, local authoring only; also MONOLITH_STUDIO_EXTENSIONS)' })
    .option('--projects', { action: 'append', help: `a project folder, or a folder of them (repeatable, also ${PROJECTS_ENV})` })
    .option('--plugins', { action: 'append', help: `a site plugin folder (repeatable, also ${PLUGINS_ENV})` })
    .option('--theme', { help: 'the theme themes/<name>/ or folder path the pages wear (server/theme.ts); without it they are neutral' });
  if (hasLegacyBrandOption(argv)) {
    process.stderr.write(`${parser.usage()}\nscripts/serve.ts: error: ${LEGACY_BRAND_OPTION_ERROR}\n`);
    return 2;
  }
  const args = parser.parse(argv);
  const fail = (msg: string, code = 2): number => {
    process.stdout.write(`ERROR: ${msg}\n`);
    return code;
  };
  if ((args.projects as string[] | null)?.length) configureProjects(args.projects as string[]);
  if ((args.plugins as string[] | null)?.length) configurePlugins(args.plugins as string[]);
  const hostName = String(args.host);
  try {
    app.configureServerMode({ readonly: Boolean(args.readonly), shared: reachesNetwork(app, hostName), theme: args.theme as string | null, plugins: pluginsRoots() });
  }
  catch (error) { return fail(errorText(error)); }
  let mount: Dict;
  try {
    mount = app.configureBuilderDataRoot(app.APP_DIR);
  } catch (error) {
    return fail(`cannot mount Builder data root: ${errorText(error)}`);
  }
  const state = app.appState;
  const port = args.port !== null ? Number(args.port) : app.DEFAULT_PORT;
  if (!fs.existsSync(path.join(app.APP_DIR, 'builder', 'builder.html'))) return fail(`builder/builder.html not found in ${app.APP_DIR}`, 1);
  try { await app.startPlugins(); }
  catch (error) { return fail(`cannot load the plugins: ${errorText(error)}`); }
  let extensionLines: string[];
  try { extensionLines = await app.startExtensions([...specsFromEnv(), ...((args.extension ?? []) as string[])]); }
  catch (error) { return fail(`cannot load the extensions: ${errorText(error)}`); }
  const server = await bind(hostName, port), address = server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : port;
  const lines = [
    'Builder',
    ...(state.shared ? ['  mode    READ-ONLY network preview', '  share   the Builder and its projects']
      : [state.readonly ? '  mode    READ-ONLY local preview' : '  mode    LOCAL AUTHORING']),
    `  app     ${app.APP_DIR}`, `  data    ${String(mount.dataRoot)}`, `  state   ${String(mount.stateRoot)}`,
    ...(projectsRoots().length ? [`  projects ${projectsRoots().join(', ')}`] : []),
    ...(state.theme ? [`  theme   ${state.theme.name}`] : []),
    ...(state.plugins.length ? [`  plugins ${state.plugins.map(plugin => plugin.id).join(', ')}`] : []),
    ...extensionLines,
    ...await seedRevisionMarksOnStart(state, String(mount.dataRoot), app.APP_DIR),
    `  open    http://${hostName}:${boundPort}/builder.html`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
  const built = app.buildBrowserModules();
  if (built !== null) {
    const failed = Object.keys(built.failed).length;
    process.stdout.write(`  build   ${String(built.sources)} browser modules, ${String(built.emitted)} compiled now${failed ? `, ${String(failed)} with errors (served as a 500 until fixed)` : ''}\n`);
  }
  const lanPort = lanPreviewPort(args.lan_readonly_port, state.readonly), lan = lanPort ? await openLanPreview(lanPort, boundPort) : null;
  if (lan) process.stdout.write(lan.line);
  return new Promise<number>(resolve => {
    const stop = (): void => {
      process.stdout.write('\nstopped\n');
      for (const listener of [server, lan?.server]) {
        listener?.close();
        listener?.closeAllConnections();
      }
      if (host.app) host.app.appState.serverBound = false;
      void (host.app?.close() ?? Promise.resolve()).then(() => resolve(0));
    };
    process.once('SIGINT', stop).once('SIGTERM', stop);
  });
}

runCli(import.meta.url, main);
