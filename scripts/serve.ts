#!/usr/bin/env node
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { COMPANION_PATH, bind, host, loadApp } from '../server/app_host.ts';
import { must } from '../server/checked.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { errorText } from '../server/errors.ts';
import { specsFromEnv } from '../server/extensions.ts';
import { BUILDER_FILES, PAIRS_ENV, PROJECTS_ENV, configurePairs, configureProjects, projectsRoots } from '../server/project_files.ts';
import { PLUGINS_ENV, configurePlugins, pluginsRoots } from '../server/plugins.ts';
import { LEGACY_BRAND_OPTION_ERROR, hasLegacyBrandOption } from '../server/theme.ts';

type App = typeof import('../server/studio_app.ts');
type Dict = Record<string, unknown>;

export const serveHooks = {
  log: (message: string): void => { process.stdout.write(message); },
  portInUse: (port: number): Promise<boolean> => lanPortInUse(port),
  companionAvailable: (port: number): Promise<boolean> => lanCompanionAvailable(port),
  spawn: (command: string, args: string[], cwd: string): ChildProcess => spawn(command, args, { cwd, stdio: 'inherit', windowsHide: true }),
};

export async function lanPortInUse(port: number): Promise<boolean> {
  const loopback = await new Promise<boolean>(resolve => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const finish = (occupied: boolean): void => {
      socket.destroy();
      resolve(occupied);
    };
    socket.once('connect', () => finish(true)).once('error', () => finish(false)).setTimeout(1000, () => finish(true));
  });
  if (loopback) return true;
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.once('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'EADDRINUSE' || error.code === 'EACCES'));
    probe.listen(port, '0.0.0.0', () => probe.close(() => resolve(false)));
  });
}

export function lanCompanionAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (available: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      request.destroy();
      resolve(available);
    };
    const request = http.get({ host: '127.0.0.1', port, path: COMPANION_PATH, agent: false }, response => {
      if (response.statusCode !== 200) {
        finish(false);
        return;
      }
      let body = '', bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 1024) finish(false);
        else body += chunk.toString('utf8');
      });
      response.once('error', () => finish(false)).once('aborted', () => finish(false)).once('end', () => {
        try {
          const status = JSON.parse(body) as Dict | null;
          finish(status?.['service'] === 'studio-lan-companion' && status['version'] === 1 && status['readonly'] === true && status['wildcard'] === true);
        } catch { finish(false); }
      });
    });
    const deadline = setTimeout(() => finish(false), 1000);
    request.once('error', () => finish(false));
  });
}

export function lanAddresses(): string[] {
  const out = new Set<string>();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) if (entry.family === 'IPv4' && !entry.address.startsWith('127.')) out.add(entry.address);
  }
  return [...out].sort();
}

export class LanCompanionKeeper {
  readonly plan: string[];
  readonly port: number;
  readonly cwd: string;
  readonly pollSeconds: number;
  process: ChildProcess | null = null;
  starts = 0;
  private timer: NodeJS.Timeout | null = null;
  private checking = false;
  private lastStatus = '';

  constructor(plan: string[], port: number, cwd: string, pollSeconds = 2.0) {
    this.plan = plan;
    this.port = port;
    this.cwd = cwd;
    this.pollSeconds = pollSeconds;
  }

  private running(): boolean {
    return this.process !== null && this.process.exitCode === null && this.process.signalCode === null;
  }

  async ensure(): Promise<string> {
    if (this.running()) return 'running';
    if (await serveHooks.portInUse(this.port)) return await serveHooks.companionAvailable(this.port) ? 'adopted' : 'blocked';
    const [command, ...args] = this.plan;
    this.process = serveHooks.spawn(must(command, 'the companion command'), args, this.cwd);
    return ++this.starts === 1 ? 'started' : 'restarted';
  }

  async start(): Promise<string> {
    this.lastStatus = await this.ensure();
    this.timer = setInterval(() => void this.watch(), this.pollSeconds * 1000);
    return this.lastStatus;
  }

  private async watch(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const status = await this.ensure();
      if (status === 'restarted') serveHooks.log(`  wifi    read-only companion had stopped; serving again on :${this.port}\n`);
      if (status === 'blocked' && this.lastStatus !== status) serveHooks.log(`  wifi    companion unavailable: port :${this.port} is occupied by another listener\n`);
      if (this.lastStatus === 'blocked' && status !== 'blocked') serveHooks.log(`  wifi    port conflict cleared; companion ${status} on :${this.port}\n`);
      this.lastStatus = status;
    } catch (error) {
      serveHooks.log(`  wifi    read-only companion could not be started: ${errorText(error)}\n`);
    }
    finally { this.checking = false; }
  }

  async close(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    const child = this.process;
    if (child === null || !this.running()) return;
    await new Promise<void>(resolve => {
      const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
      child.once('exit', () => {
        clearTimeout(kill);
        resolve();
      });
      child.kill();
    });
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
    .option('--host', { default: '127.0.0.1', help: 'the address to listen on; any but loopback makes a read-only network preview of the shared projects' })
    .option('--readonly', { action: 'store_true', help: 'disable Builder write endpoints' })
    .option('--lan-readonly-port', { type: 'int', default: null, help: 'local authoring also keeps a read-only network preview on 0.0.0.0:<port> for phones on the Wi-Fi (off unless given)' })
    .option('--share', { action: 'append', help: 'a locally listed dataset a network preview serves beside the tracked projects (repeatable)' })
    .option('--extension', { action: 'append', help: 'a local extension module to load (repeatable, local authoring only; also MONOLITH_STUDIO_EXTENSIONS)' })
    .option('--projects', { action: 'append', help: `a projects root: its project folders take the place of the checkout's projects (repeatable, also ${PROJECTS_ENV})` })
    .option('--pairs', { help: `a pair matrices folder served under ${BUILDER_FILES.pairs} (also ${PAIRS_ENV})` })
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
  if (typeof args.pairs === 'string' && args.pairs) configurePairs(args.pairs);
  if ((args.plugins as string[] | null)?.length) configurePlugins(args.plugins as string[]);
  const hostName = String(args.host), share = (args.share ?? []) as string[];
  try {
    app.configureServerMode({ readonly: Boolean(args.readonly), shared: reachesNetwork(app, hostName) ? share : null, theme: args.theme as string | null, plugins: pluginsRoots() });
  }
  catch (error) { return fail(errorText(error)); }
  let mount: Dict;
  try {
    mount = app.configureBuilderDataRoot(app.APP_DIR);
  } catch (error) {
    return fail(`cannot mount Builder data root: ${errorText(error)}`);
  }
  const state = app.appState, unlisted = app.unlistedShares(share);
  if (unlisted.length) return fail(`--share ${unlisted.join(', ')}: the local registry lists no such dataset (the tracked projects are always shared)`);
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
    ...(state.shared !== null ? ['  mode    READ-ONLY network preview', `  share   the Builder and the tracked projects${state.shared.map(d => `, ${d}`).join('')}`]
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
  let keeper: LanCompanionKeeper | null = null;
  const plan = app.lanCompanionPlan({ readonly: state.readonly, lanPort: args.lan_readonly_port === null ? null : Number(args.lan_readonly_port), share });
  if (plan !== null) {
    const lanPort = Number(plan[plan.indexOf('--port') + 1]);
    keeper = new LanCompanionKeeper(plan, lanPort, app.APP_DIR);
    const started = await keeper.start();
    const hosts = lanAddresses();
    process.stdout.write(started === 'adopted' ? `  wifi    read-only companion already listening on :${lanPort}\n`
      : started === 'blocked' ? `  wifi    companion unavailable: port :${lanPort} is occupied by another listener\n`
        : `  wifi    read-only companion ${(hosts.length ? hosts : ["<this machine's LAN address>"]).map(item => `http://${item}:${lanPort}/builder.html`).join(', ')}\n`);
  }
  return new Promise<number>(resolve => {
    const stop = (): void => {
      process.stdout.write('\nstopped\n');
      server.close();
      server.closeAllConnections();
      if (host.app) host.app.appState.serverBound = false;
      void (keeper?.close() ?? Promise.resolve()).then(async () => {
        await host.app?.close();
        resolve(0);
      });
    };
    process.once('SIGINT', stop).once('SIGTERM', stop);
  });
}

runCli(import.meta.url, main);
