// Site plugins (server/plugins.ts, server/plugin_runtime.ts, server/studio_app.ts,
// pipeline/package_builder_deploy.ts, scripts/site.ts, server/builder_contexts.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  CORE_IMPORT_PREFIX,
  PLUGINS_DIR,
  PLUGINS_ENV,
  PLUGIN_DOCUMENT,
  PLUGIN_FORMAT,
  configurePlugins,
  loadPlugin,
  loadPlugins,
  pluginEntryPaths,
  pluginManifestFromHtml,
  pluginsPage,
  pluginsRoots,
  takePluginsOption,
} from '../../server/plugins.ts';
import { ensureNodePluginsLoaded } from '../../server/plugin_runtime.ts';
import { BuilderContext } from '../../server/builder_contexts.ts';
import { readText } from '../../server/files.ts';
import * as runtimeAssets from '../../pipeline/builder_runtime_assets.ts';
import * as deployPolicy from '../../pipeline/builder_deploy_policy.ts';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import { buildSite, readProfile, siteHooks } from '../../scripts/site.ts';
import * as app from '../../server/studio_app.ts';
import { PROJECTS_ENV, PROJECT_DOCUMENT, configureProjects } from '../../server/project_files.ts';
import { contextGenerator, type ContextGeneratorPlugin } from '../../core/project-plugins.js';
import { computeRuntimeClosure } from '../../pipeline/builder_runtime_closure.ts';
import { serveApp } from './http.support.ts';

type Dict = Record<string, unknown>;

function temporary(action: (dir: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-site-plugins-')));
    const savedPlugins = process.env[PLUGINS_ENV];
    const savedProjects = process.env[PROJECTS_ENV];
    try {
      await action(dir);
    } finally {
      if (savedPlugins === undefined) delete process.env[PLUGINS_ENV];
      else process.env[PLUGINS_ENV] = savedPlugins;
      if (savedProjects === undefined) delete process.env[PROJECTS_ENV];
      else process.env[PROJECTS_ENV] = savedProjects;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

function writeFile(target: string, body: string | object): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, typeof body === 'string' ? body : JSON.stringify(body, null, 2) + '\n', 'utf8');
}

function writeSyntheticGlb(target: string, meshName: string): void {
  const positions = Buffer.alloc(36);
  [0, 0, 0, 10, 0, 0, 0, 20, 30].forEach((value, k) => positions.writeFloatLE(value, k * 4));
  const document = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: meshName, mesh: 0 }],
    meshes: [{ name: meshName, primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [10, 20, 30] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
  };
  let json = Buffer.from(JSON.stringify(document), 'utf8');
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const chunk = (kind: number, body: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(body.length, 0);
    head.writeUInt32LE(kind, 4);
    return Buffer.concat([head, body]);
  };
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + positions.length, 8);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, Buffer.concat([header, chunk(0x4e4f534a, json), chunk(0x004e4942, positions)]));
}

function writeSyntheticProject(root: string, id = 'demo-proj'): string {
  const projectDir = path.join(root, id);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  writeSyntheticGlb(path.join(projectDir, 'model', 'shared.glb'), 'demo_part');
  writeFile(path.join(projectDir, 'model', 'manifest.json'), {
    assembly: {
      parts: [{
        occId: 'occ_demo', geomId: 'geom_demo', componentId: 'component_demo',
        sourcePath: 'root/demo:1', path: 'root/demo:1', comp: 'demo_part', m: identity, c: [0, 0, 0],
      }],
    },
  });
  writeFile(path.join(projectDir, 'model', 'appearances.json'), { version: 1, materials: {} });
  writeFile(path.join(projectDir, 'model', 'decision_matrix.json'), {
    version: 1,
    _rev: 1,
    codeOrder: ['edition'],
    axes: [{ id: 'edition', label: 'Edition', values: [{ code: 'std', label: 'Standard', default: true, codeParts: ['STD'] }] }],
    sections: [{ id: 'main', label: 'Main' }],
    rows: [{ id: 'row_demo', name: 'Demo part', section: 'main', kind: 'subassembly', occurrences: ['occ_demo'], cells: { edition: { std: 'need' } } }],
  });
  writeFile(path.join(projectDir, 'guide', 'sequence.json'), {
    version: 2,
    _rev: 1,
    format: 'monolith-sequence-doc-v2',
    dataset: id,
    seq: {
      timelineVersion: 1,
      stageOrder: ['build'],
      groups: [{ id: 'grp_demo', name: 'Demo', members: ['occ|occ_demo'] }],
      roleGroup: { 'occ|occ_demo': 'grp_demo' },
      steps: [{ key: 's1', id: 's1', stageId: 'build', title: 'Place demo part', desc: 'Place it.', group: 'Build', focus: ['occ|occ_demo'] }],
      stageTimelines: {
        build: {
          version: 1,
          id: 'build',
          label: 'Build',
          initial: { visible: ['occ|occ_demo'], pose: {}, rotation: {}, rotationPivot: {} },
          segments: [{
            kind: 'step', stepKey: 's1', durationMs: 200,
            bridgeBefore: { kind: 'bridge', durationMs: 100, visibility: { reveal: [], hide: [] }, tracks: [] },
            visibility: { reveal: [], hide: [] }, focusEffective: ['occ|occ_demo'], behaviors: {}, tracks: [],
          }],
        },
      },
    },
  });
  writeFile(path.join(projectDir, PROJECT_DOCUMENT), {
    format: 'builder-project-v1',
    id,
    registry: {
      project: id,
      projectLabel: 'Demo project',
      label: 'Demo project',
      seq: id,
      instanced: true,
      repo: `acme/${id}`,
      repoLicense: 'MIT',
      derived: { bom: false, provenance: false },
    },
    settings: {
      projectAvailability: true,
      phaseSurfaces: { 'builder.project-selector': false, 'builder.introduction': false, 'builder.download': false },
      stageReleases: { build: true },
    },
  });
  return projectDir;
}

function writeSyntheticPlugin(
  root: string,
  id: string,
  options: {
    browserJs?: string;
    browserTs?: string;
    browserFiles?: Record<string, string>;
    nodeTs?: string;
    manifestExtra?: Dict;
  } = {},
): string {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest: Dict = { format: PLUGIN_FORMAT, id, ...(options.manifestExtra ?? {}) };
  if (options.browserJs !== undefined) {
    manifest.browser = { dir: 'browser', entry: 'index.js' };
    writeFile(path.join(dir, 'browser', 'index.js'), options.browserJs);
  } else if (options.browserTs !== undefined) {
    manifest.browser = { dir: 'browser', entry: 'index.js' };
    writeFile(path.join(dir, 'browser', 'index.ts'), options.browserTs);
  }
  for (const [rel, text] of Object.entries(options.browserFiles ?? {})) {
    writeFile(path.join(dir, 'browser', rel), text);
  }
  if (options.nodeTs !== undefined) {
    manifest.node = { entry: 'node/index.ts' };
    writeFile(path.join(dir, 'node', 'index.ts'), options.nodeTs);
  }
  writeFile(path.join(dir, PLUGIN_DOCUMENT), manifest);
  return dir;
}

test('loadPlugins validates builder-plugin-v1 manifests and refuses escaping paths, symlinks and duplicate ids', temporary(dir => {
  const validJs = writeSyntheticPlugin(dir, 'acme-js', { browserJs: 'export function register() {}\n' });
  const validTs = writeSyntheticPlugin(dir, 'acme-ts', { browserTs: 'export function register(): void {}\n', nodeTs: 'export function register(): void {}\n' });
  const loaded = loadPlugins([validJs, validTs]);
  assert.deepEqual(loaded.map(p => p.id), ['acme-js', 'acme-ts']);
  assert.equal(loaded[0]?.browser?.moduleUrl, './plugins/acme-js/index.js');
  assert.equal(loaded[0]?.node, null);
  assert.equal(loaded[1]?.browser?.moduleUrl, './plugins/acme-ts/index.js');
  assert.ok(loaded[1]?.node?.entry.endsWith(path.join('node', 'index.ts')));

  // Duplicate plugin id is refused.
  const dup = writeSyntheticPlugin(path.join(dir, 'copy'), 'acme-js', { browserJs: 'export {};\n' });
  assert.throws(() => loadPlugins([validJs, dup]), /duplicate plugin id: acme-js/);

  // Missing folder or missing manifest.
  assert.throws(() => loadPlugin(path.join(dir, 'no-such-plugin')), /plugin folder not found/);
  const emptyDir = path.join(dir, 'empty');
  fs.mkdirSync(emptyDir);
  assert.throws(() => loadPlugin(emptyDir), /no plugin manifest/);

  // Unknown fields, bad format, bad id, missing browser and node.
  const badCases: [string, Dict, RegExp][] = [
    ['unknown-field', { format: PLUGIN_FORMAT, id: 'ok', extra: 1, browser: { entry: 'index.js' } }, /unknown fields extra/],
    ['bad-format', { format: 'builder-plugin-v9', id: 'ok', browser: { entry: 'index.js' } }, /format must be builder-plugin-v1/],
    ['bad-id-upper', { format: PLUGIN_FORMAT, id: 'BadId', browser: { entry: 'index.js' } }, /id must match/],
    ['bad-id-under', { format: PLUGIN_FORMAT, id: 'bad_id', browser: { entry: 'index.js' } }, /id must match/],
    ['neither', { format: PLUGIN_FORMAT, id: 'empty-one' }, /must declare browser or node/],
    ['escape-dir', { format: PLUGIN_FORMAT, id: 'esc-dir', browser: { dir: '../outside', entry: 'index.js' } }, /stay inside the plugin directory/],
    ['escape-entry', { format: PLUGIN_FORMAT, id: 'esc-entry', browser: { dir: 'browser', entry: '../escape.js' } }, /stay inside the plugin directory/],
    ['escape-node', { format: PLUGIN_FORMAT, id: 'esc-node', node: { entry: '../../outside.ts' } }, /stay inside the plugin directory/],
    ['bad-browser-ext', { format: PLUGIN_FORMAT, id: 'bad-ext', browser: { entry: 'index.ts' } }, /must end in \.js or \.mjs/],
    ['unknown-browser-field', { format: PLUGIN_FORMAT, id: 'bad-bf', browser: { entry: 'index.js', extra: true } }, /browser has unknown fields/],
    ['unknown-node-field', { format: PLUGIN_FORMAT, id: 'bad-nf', node: { entry: 'index.ts', extra: true } }, /node has unknown fields/],
  ];
  for (const [name, manifest, pattern] of badCases) {
    const pdir = path.join(dir, 'bad', name);
    fs.mkdirSync(path.join(pdir, 'browser'), { recursive: true });
    writeFile(path.join(pdir, PLUGIN_DOCUMENT), manifest);
    assert.throws(() => loadPlugin(pdir), pattern, name);
  }

  // Symlink refusal (manifest, browser entry, node entry).
  const secret = path.join(dir, 'secret.js');
  writeFile(secret, 'export const secret = 1;\n');
  const symManifestDir = path.join(dir, 'sym-manifest');
  fs.mkdirSync(symManifestDir, { recursive: true });
  fs.symlinkSync(path.join(validJs, PLUGIN_DOCUMENT), path.join(symManifestDir, PLUGIN_DOCUMENT));
  assert.throws(() => loadPlugin(symManifestDir), /no plugin manifest/);

  const symEntryDir = path.join(dir, 'sym-entry');
  writeFile(path.join(symEntryDir, PLUGIN_DOCUMENT), { format: PLUGIN_FORMAT, id: 'sym-entry', browser: { dir: 'browser', entry: 'index.js' } });
  fs.mkdirSync(path.join(symEntryDir, 'browser'), { recursive: true });
  fs.symlinkSync(secret, path.join(symEntryDir, 'browser', 'index.js'));
  assert.throws(() => loadPlugin(symEntryDir), /symlinks are forbidden/);

  const symNodeDir = path.join(dir, 'sym-node');
  writeFile(path.join(symNodeDir, PLUGIN_DOCUMENT), { format: PLUGIN_FORMAT, id: 'sym-node', node: { entry: 'node.js' } });
  fs.symlinkSync(secret, path.join(symNodeDir, 'node.js'));
  assert.throws(() => loadPlugin(symNodeDir), /symlinks are forbidden/);

  // CLI option helper parses repeatable --plugins and populates env.
  const env: NodeJS.ProcessEnv = {};
  const rest = takePluginsOption(['--foo', '--plugins', validJs, `--plugins=${validTs}`, 'bar'], env);
  assert.deepEqual(rest, ['--foo', 'bar']);
  assert.deepEqual(pluginsRoots(env), [validJs, validTs]);
}));

test('pluginsPage, pluginManifestFromHtml and pluginEntryPaths preserve neutral HTML and inject importmap + manifest cleanly', temporary(dir => {
  const neutralHtml = `<!doctype html><html><head><title>BuildThrough</title><script type="importmap">${JSON.stringify({ imports: deployPolicy.REQUIRED_IMPORTMAP })}</script></head><body></body></html>`;
  assert.equal(pluginsPage(neutralHtml, []), neutralHtml, '0 plugins produces byte-identical HTML');
  assert.deepEqual(pluginManifestFromHtml(neutralHtml), { present: false, count: 0, modules: [], invalid: [] });
  assert.deepEqual(pluginEntryPaths(neutralHtml), []);

  const nodeOnly = loadPlugin(writeSyntheticPlugin(dir, 'node-only', { nodeTs: 'export function register(): void {}\n' }));
  assert.equal(pluginsPage(neutralHtml, [nodeOnly]), neutralHtml, 'node-only plugin keeps HTML byte-identical');

  const browserPlugin = loadPlugin(writeSyntheticPlugin(dir, 'acme-ui', { browserJs: 'export function register() {}\n' }));
  const plugged = pluginsPage(neutralHtml, [browserPlugin]);
  assert.notEqual(plugged, neutralHtml);
  const imports = deployPolicy.importmapImports(plugged);
  assert.deepEqual(imports, { ...deployPolicy.REQUIRED_IMPORTMAP, [CORE_IMPORT_PREFIX]: './core/' });
  assert.deepEqual(pluginManifestFromHtml(plugged), { present: true, count: 1, modules: ['./plugins/acme-ui/index.js'], invalid: [] });
  assert.deepEqual(pluginEntryPaths(plugged), ['plugins/acme-ui/index.js']);

  // Sealed paths validate and normalize back to logical plugin entry paths.
  const hash = 'a'.repeat(64);
  const sealedHtml = plugged.replace('./plugins/acme-ui/index.js', `./_runtime/${hash}/plugins/acme-ui/index.js`);
  assert.deepEqual(pluginManifestFromHtml(sealedHtml), { present: true, count: 1, modules: [`./_runtime/${hash}/plugins/acme-ui/index.js`], invalid: [] });
  assert.deepEqual(pluginEntryPaths(sealedHtml), ['plugins/acme-ui/index.js']);

  // Invalid manifest cases fail closed.
  assert.ok(pluginManifestFromHtml('<script type="application/json" id="builder-plugins">{bad</script>').invalid.length > 0);
  assert.ok(pluginManifestFromHtml('<script type="application/json" id="builder-plugins">{"version":2,"modules":[]}</script>').invalid.length > 0);
  assert.ok(pluginManifestFromHtml('<script type="application/json" id="builder-plugins">{"version":1,"modules":["./plugins/acme/../bad.js"]}</script>').invalid.length > 0);
  const doubled = plugged.replace('</head>', '<script type="application/json" id="builder-plugins">{"version":1,"modules":[]}</script></head>');
  assert.ok(pluginManifestFromHtml(doubled).invalid.some(msg => msg.includes('multiple')));
}));

test('studio_app serves browser plugins (.js and stripped .ts) and injects builder-plugins in local and readonly/shared modes while refusing traversal and symlinks', temporary(async dir => {
  const jsPluginDir = writeSyntheticPlugin(dir, 'alpha-js', {
    browserJs: 'export const marker = "alpha-js-ok";\n',
    browserFiles: { 'sub/data.json': '{"ok":true}\n', '.env': 'SECRET=1\n' },
  });
  const tsPluginDir = writeSyntheticPlugin(dir, 'beta-ts', {
    browserTs: 'export const value: number = 42;\nexport function register(): void {}\n',
  });
  const outsideFile = path.join(dir, 'outside.js');
  writeFile(outsideFile, 'export const leaked = true;\n');
  fs.symlinkSync(outsideFile, path.join(jsPluginDir, 'browser', 'escape-link.js'));

  const dataRoot = path.join(dir, 'data');
  writeFile(path.join(dataRoot, 'core', 'datasets.registry.json'), { schemaVersion: 3, datasets: {} });

  // Local authoring mode with both plugins loaded.
  const local = await serveApp({ root: dataRoot });
  try {
    app.configureServerMode({ readonly: false, shared: null, plugins: [jsPluginDir, tsPluginDir] });
    const htmlReply = await local.request('GET', '/builder.html');
    assert.equal(htmlReply.status, 200);
    const html = htmlReply.body.toString('utf8');
    assert.deepEqual(pluginEntryPaths(html), ['plugins/alpha-js/index.js', 'plugins/beta-ts/index.js']);
    assert.deepEqual(deployPolicy.importmapImports(html), { ...deployPolicy.REQUIRED_IMPORTMAP, [CORE_IMPORT_PREFIX]: './core/' });

    const jsReply = await local.request('GET', '/plugins/alpha-js/index.js');
    assert.equal(jsReply.status, 200);
    assert.match(String(jsReply.headers['content-type']), /text\/javascript/);
    assert.match(jsReply.body.toString('utf8'), /alpha-js-ok/);

    const headReply = await local.request('HEAD', '/plugins/alpha-js/index.js');
    assert.equal(headReply.status, 200);
    assert.equal(headReply.body.length, 0);

    const tsReply = await local.request('GET', '/plugins/beta-ts/index.js');
    assert.equal(tsReply.status, 200);
    assert.match(String(tsReply.headers['content-type']), /text\/javascript/);
    const stripped = tsReply.body.toString('utf8');
    assert.match(stripped, /export const value/);
    assert.ok(!stripped.includes(': number'), 'TypeScript annotations are stripped when serving .ts as .js');

    const jsonReply = await local.request('GET', '/plugins/alpha-js/sub/data.json');
    assert.equal(jsonReply.status, 200);
    assert.deepEqual(jsonReply.json, { ok: true });

    // Refused paths: symlink, traversal, raw .ts, hidden dotfile, unknown plugin.
    for (const denied of [
      '/plugins/alpha-js/escape-link.js',
      '/plugins/alpha-js/%2e%2e/outside.js',
      '/plugins/alpha-js/../outside.js',
      '/plugins/beta-ts/index.ts',
      '/plugins/alpha-js/.env',
      '/plugins/unknown/index.js',
      '/plugins/',
      '/plugins/alpha-js/',
    ]) {
      assert.equal((await local.request('GET', denied)).status, 404, denied);
    }

    // State carry and LAN companion plan preserve plugins.
    const plan = app.lanCompanionPlan({ readonly: false, lanPort: 8790, share: [] });
    assert.ok(plan !== null);
    assert.deepEqual(
      plan.filter((v, i) => v === '--plugins' || plan[i - 1] === '--plugins'),
      ['--plugins', jsPluginDir, '--plugins', tsPluginDir],
    );
    const carried = app.exportState();
    assert.deepEqual(carried.plugins, [jsPluginDir, tsPluginDir]);
  } finally {
    await local.close();
  }

  // Readonly + network-share mode still injects builder-plugins and serves /plugins/<id>/... while blocking traversal/dotfiles.
  const shared = await serveApp({ root: dataRoot, readonly: true, shared: [] });
  try {
    app.configureServerMode({ readonly: true, shared: [], plugins: [jsPluginDir, tsPluginDir] });
    const htmlReply = await shared.request('GET', '/builder.html');
    assert.equal(htmlReply.status, 200);
    assert.deepEqual(pluginEntryPaths(htmlReply.body.toString('utf8')), ['plugins/alpha-js/index.js', 'plugins/beta-ts/index.js']);
    assert.equal((await shared.request('GET', '/plugins/alpha-js/index.js')).status, 200);
    assert.equal((await shared.request('GET', '/plugins/beta-ts/index.js')).status, 200);
    assert.equal((await shared.request('GET', '/plugins/alpha-js/escape-link.js')).status, 404);
    assert.equal((await shared.request('GET', '/plugins/alpha-js/.env')).status, 403);
    assert.equal((await shared.request('GET', '/plugins/alpha-js/%2e%2e/outside.js')).status, 403);
  } finally {
    await shared.close();
  }
}));

test('package_builder_deploy seals synthetic project + plugin, passes verify and --verify-only without --plugins, keeps metadata budget clean and fails closed on undeclared plugin files', { timeout: 120000 }, temporary(async dir => {
  const projectDir = writeSyntheticProject(path.join(dir, 'projects'), 'demo-proj');

  const pluginDir = writeSyntheticPlugin(path.join(dir, 'plugins'), 'acme-demo', {
    browserTs: [
      "import { registerGeneratorPlugin } from 'buildthrough/core/project-plugins.js';",
      "import { PLUGIN_LABEL } from './helper.js';",
      'export function register(): void {',
      '  registerGeneratorPlugin({ id: PLUGIN_LABEL });',
      '}',
      '',
    ].join('\n'),
    browserFiles: {
      'helper.js': "export const PLUGIN_LABEL = 'acme-demo-gen';\n//# sourceMappingURL=helper.js.map\n",
    },
    nodeTs: [
      "import { registerGeneratorPlugin } from 'buildthrough/core/project-plugins.js';",
      'export function register(): void {',
      "  registerGeneratorPlugin({ id: 'acme-demo-node-gen' });",
      '}',
      '',
    ].join('\n'),
  });

  configureProjects([projectDir]);
  configurePlugins([]);

  // Neutral bundle (0 plugins): no plugins/ directory, no builder-plugins tag, exact REQUIRED_IMPORTMAP.
  const neutralOut = path.join(dir, 'bundle-neutral');
  const neutralResult = await packager.packageBundle(neutralOut, ['demo-proj'], { plugins: [] });
  assert.equal(neutralResult.ok, true, JSON.stringify(neutralResult.violations));
  const neutralHtml = readText(path.join(neutralOut, 'builder.html'));
  assert.equal(pluginManifestFromHtml(neutralHtml).present, false);
  const neutralRuntime = runtimeAssets.identity(neutralOut);
  assert.ok(neutralRuntime !== null);
  assert.equal(Object.keys(neutralRuntime.files).some(f => f.startsWith(PLUGINS_DIR)), false);
  assert.equal(fs.existsSync(path.join(neutralOut, 'plugins')), false, 'neutral bundle creates no plugins directory');
  assert.ok(!neutralHtml.includes(CORE_IMPORT_PREFIX));

  // Plugged bundle: seals plugins/ and ./core/ cleanly under _runtime/<hash>/.
  const pluggedOut = path.join(dir, 'bundle-plugged');
  const pluggedResult = await packager.packageBundle(pluggedOut, ['demo-proj'], { plugins: [pluginDir] });
  assert.equal(pluggedResult.ok, true, JSON.stringify(pluggedResult.violations));

  const runtime = runtimeAssets.identity(pluggedOut);
  assert.ok(runtime !== null, 'bundle runtime is sealed');
  const sealedPrefix = runtimeAssets.prefix(runtime);
  assert.ok(Object.hasOwn(runtime.files, 'plugins/acme-demo/index.js'), 'plugin entry is sealed in runtime identity');
  assert.ok(Object.hasOwn(runtime.files, 'plugins/acme-demo/helper.js'), 'plugin dependency is sealed in runtime identity');
  assert.equal(fs.existsSync(path.join(pluggedOut, 'plugins', 'acme-demo', 'index.js')), false, 'no unsealed plugin entry alias at bundle root');
  assert.equal(fs.existsSync(path.join(pluggedOut, 'plugins', 'acme-demo', 'helper.js')), false, 'no unsealed plugin helper alias at bundle root');

  const sealedHelper = readText(path.join(pluggedOut, sealedPrefix, 'plugins/acme-demo/helper.js'));
  assert.ok(!sealedHelper.includes('sourceMappingURL='), 'sourceMappingURL link is stripped from packaged plugin scripts');

  const sealedHtml = readText(path.join(pluggedOut, 'builder.html'));
  assert.deepEqual(pluginManifestFromHtml(sealedHtml), {
    present: true,
    count: 1,
    modules: [`./${sealedPrefix}plugins/acme-demo/index.js`],
    invalid: [],
  });
  assert.equal(deployPolicy.importmapImports(sealedHtml)[CORE_IMPORT_PREFIX], `./${sealedPrefix}core/`);

  // Loading budget keeps plugin modules out of staticProfiles.metadata and within budget.
  const gateReports = pluggedResult.gateReports as {
    runtimeClosure: { files: string[]; staticProfiles: { metadata: { files: string[] } } };
    loadingBudgets: { ok: boolean; measurements: { budget: string; bytes: number; limitBytes: number }[] };
    plugins: { declared: string[]; files: number };
  };
  assert.equal(gateReports.loadingBudgets.ok, true);
  assert.ok(gateReports.runtimeClosure.files.includes('plugins/acme-demo/index.js'));
  assert.ok(gateReports.runtimeClosure.files.includes('plugins/acme-demo/helper.js'));
  assert.equal(gateReports.runtimeClosure.staticProfiles.metadata.files.some(f => f.startsWith(PLUGINS_DIR)), false, 'plugin modules stay out of eager metadata profile');
  assert.deepEqual(gateReports.plugins.declared, ['acme-demo']);
  assert.equal(gateReports.plugins.files, 2);

  // Full verify() and CLI --verify-only pass WITHOUT --plugins or BUILDER_PLUGINS.
  delete process.env[PLUGINS_ENV];
  const verified = await packager.verify(pluggedOut);
  assert.equal(verified.ok, true, JSON.stringify(verified.violations));
  const cliExit = await packager.main(['--verify-only', pluggedOut]);
  assert.equal(cliExit, 0, '--verify-only succeeds without --plugins');

  // Failing closed: dropping an undeclared file under plugins/ or tampering with importmap fails verification.
  const tamperedLogical = path.join(dir, 'tampered-logical');
  await runtimeAssets.withLogicalView(pluggedOut, async view => {
    fs.cpSync(view, tamperedLogical, { recursive: true });
    writeFile(path.join(tamperedLogical, 'plugins', 'stray', 'rogue.js'), 'export const rogue = 1;\n');
    const bad = await packager.verifyLogicalBundle(tamperedLogical);
    assert.equal(bad.ok, false);
    const violations = bad.violations as string[];
    assert.ok(violations.some(v => v.includes('undeclared plugin file shipped: plugins/stray/rogue.js')), JSON.stringify(violations));
    assert.ok(violations.some(v => v.includes('unreachable runtime module: plugins/stray/rogue.js')), JSON.stringify(violations));
  });

  // Neutral bundle also refuses any file dropped under plugins/ or an unrequested buildthrough/core/ importmap.
  const tamperedNeutral = path.join(dir, 'tampered-neutral');
  await runtimeAssets.withLogicalView(neutralOut, async view => {
    fs.cpSync(view, tamperedNeutral, { recursive: true });
    writeFile(path.join(tamperedNeutral, 'plugins', 'unexpected', 'x.txt'), 'nope\n');
    const bad = await packager.verifyLogicalBundle(tamperedNeutral);
    assert.equal(bad.ok, false);
    assert.ok((bad.violations as string[]).some(v => v.includes('undeclared plugin file shipped: plugins/unexpected/x.txt')), JSON.stringify(bad.violations));
    fs.rmSync(path.join(tamperedNeutral, 'plugins'), { recursive: true, force: true });
    const htmlPath = path.join(tamperedNeutral, 'builder.html');
    fs.writeFileSync(htmlPath, readText(htmlPath).replace('"three/addons/": "./vendor/three/addons/"', '"three/addons/": "./vendor/three/addons/", "buildthrough/core/": "./core/"'));
    const badMap = await packager.verifyLogicalBundle(tamperedNeutral);
    assert.equal(badMap.ok, false);
    assert.ok((badMap.violations as string[]).some(v => v.includes('builder.html importmap differs from required importmap')), JSON.stringify(badMap.violations));
  });

  // computeRuntimeClosure rejects symlinked mounted plugin files and importmap prefix escapes.
  const closureRoot = path.join(dir, 'closure-root');
  const mountDir = path.join(dir, 'closure-mount');
  writeFile(path.join(closureRoot, 'main.js'), 'export const main = 1;\n');
  writeFile(path.join(closureRoot, 'core', 'ok.js'), 'export const ok = 1;\n');
  writeFile(path.join(closureRoot, 'secret.js'), 'export const secret = 1;\n');
  writeFile(path.join(mountDir, 'real.js'), "import 'buildthrough/core/ok.js';\n");
  fs.symlinkSync(path.join(closureRoot, 'secret.js'), path.join(mountDir, 'sym.js'));
  const goodClosure = computeRuntimeClosure({
    root: closureRoot,
    entries: ['main.js'],
    lazyEntries: ['plugins/demo/real.js'],
    staticProfiles: { metadata: ['main.js'] },
    importMap: { [CORE_IMPORT_PREFIX]: './core/' },
    mounts: { 'plugins/demo/': mountDir },
  });
  assert.deepEqual(goodClosure.files, ['core/ok.js', 'main.js', 'plugins/demo/real.js']);
  assert.deepEqual(goodClosure.staticProfiles['metadata']?.files, ['main.js']);
  assert.throws(() => computeRuntimeClosure({
    root: closureRoot,
    entries: ['main.js'],
    lazyEntries: ['plugins/demo/sym.js'],
    importMap: { [CORE_IMPORT_PREFIX]: './core/' },
    mounts: { 'plugins/demo/': mountDir },
  }), /symlink mounted dependency refused/);
  writeFile(path.join(mountDir, 'escape.js'), "import 'buildthrough/core/../secret.js';\n");
  assert.throws(() => computeRuntimeClosure({
    root: closureRoot,
    entries: ['main.js'],
    lazyEntries: ['plugins/demo/escape.js'],
    importMap: { [CORE_IMPORT_PREFIX]: './core/' },
    mounts: { 'plugins/demo/': mountDir },
  }), /escapes importmap prefix/);
}));

test('site.ts readProfile validates plugins in builder-site-v1 and buildSite forwards --plugins and BUILDER_PLUGINS', temporary(async dir => {
  const pluginDir = writeSyntheticPlugin(dir, 'acme-site-plugin', { browserJs: 'export function register() {}\n' });
  const projDir = path.join(dir, 'widget');
  writeFile(path.join(projDir, PROJECT_DOCUMENT), {
    format: 'builder-project-v1',
    id: 'widget',
    registry: { project: 'widget', projectLabel: 'Widget', label: 'Widget', seq: 'widget', instanced: true, derived: {} },
    settings: {},
  });
  writeFile(path.join(projDir, 'guide', 'sequence.json'), { seq: { stageOrder: ['s1'] } });

  const profileFile = path.join(dir, 'site.json');
  writeFile(profileFile, { format: 'builder-site-v1', plugins: ['acme-site-plugin'], projects: [{ path: 'widget' }] });
  const parsed = readProfile(profileFile);
  assert.deepEqual(parsed.plugins, ['acme-site-plugin']);

  // Invalid plugins field cases are refused.
  for (const [bad, pattern] of [
    ['acme-site-plugin', /plugins must be a list/],
    [[''], /plugins must be a list/],
    [['missing-plugin'], /plugins:.*plugin folder not found/],
    [['acme-site-plugin', 'acme-site-plugin'], /plugins:.*duplicate plugin id/],
  ] as const) {
    const badFile = path.join(dir, 'bad-site.json');
    writeFile(badFile, { format: 'builder-site-v1', plugins: bad, projects: [{ path: 'widget' }] });
    assert.throws(() => readProfile(badFile), pattern, JSON.stringify(bad));
  }

  // buildSite forwards --plugins and BUILDER_PLUGINS to packager.
  const savedHooks = { ...siteHooks };
  const calls: { args: string[]; env?: NodeJS.ProcessEnv }[] = [];
  const out = path.join(dir, 'out');
  const cache = path.join(dir, 'cache');
  delete process.env[PLUGINS_ENV];
  try {
    siteHooks.packager = (args, env) => {
      calls.push({ args, ...(env ? { env } : {}) });
      writeFile(path.join(out, 'bundle-manifest.json'), { datasets: ['widget'] });
      const reportIndex = args.indexOf('--report');
      if (reportIndex >= 0 && args[reportIndex + 1]) {
        writeFile(args[reportIndex + 1] as string, { verification: { cards: { widget: { project: 'widget', path: 'card', inputs: 'h1', from: 'project' } } } });
      }
      return 0;
    };
    assert.equal(await buildSite(profileFile, out, cache), 0);
    assert.equal(calls.length, 2, 'packaged once and verified');
    const packageCall = calls[0];
    assert.ok(packageCall);
    const flagIndex = packageCall.args.indexOf('--plugins');
    assert.ok(flagIndex >= 0, 'packaging args include --plugins');
    assert.equal(packageCall.args[flagIndex + 1], pluginDir);
    assert.equal(packageCall.env?.[PLUGINS_ENV], pluginDir);
  } finally {
    Object.assign(siteHooks, savedHooks);
  }
}));

test('ensureNodePluginsLoaded loads an external Node plugin importing buildthrough/core/project-plugins.js and registers a context generator in main and BuilderContext graphs', temporary(async dir => {
  const customId = 'synthetic-ctx-gen';
  const pluginDir = writeSyntheticPlugin(dir, 'ctx-plugin', {
    nodeTs: [
      "import { registerContextGenerator } from 'buildthrough/core/project-plugins.js';",
      'export function register(): void {',
      '  registerContextGenerator({',
      `    id: '${customId}',`,
      "    smartKind: 'synthetic-ctx',",
      '    normalizeDeclared: () => ({ problems: [] }),',
      '    specProblems: () => [],',
      "    resolveSample: () => ({ ok: true, input: { kind: 'demo' }, box: { min: [0, 0, 0], max: [10, 10, 10] }, subject: false }),",
      "    compileRecord: () => ({ initialState: 'visible', context: { ok: true } }),",
      '    clipWindow: () => ({ min: [0, 0, 0], max: [10, 10, 10] }),',
      '  });',
      '}',
      '',
    ].join('\n'),
  });

  const loaded = await ensureNodePluginsLoaded({ plugins: [pluginDir] });
  assert.deepEqual(loaded.map(p => p.id), ['ctx-plugin']);
  const gen = contextGenerator(customId);
  assert.ok(gen !== null, 'custom context generator is registered in the main Node graph');
  assert.equal(gen.id, customId);
  assert.equal(gen.smartKind, 'synthetic-ctx');
  assert.deepEqual(gen.clipWindow({}, {}, {}), { min: [0, 0, 0], max: [10, 10, 10] });

  // BuilderContext with loadPlugins: true loads configured plugins into its isolated tagged module graph.
  configurePlugins([pluginDir]);
  const ctx = new BuilderContext({
    name: 'plugin-ctx-test',
    loadLocation: undefined,
    callLocation: undefined,
    loadPlugins: true,
    entries: ['core/project-plugins.js'],
  });
  try {
    await ctx.ready();
    const pluginsMod = ctx.module<{ contextGenerator: (id: unknown) => ContextGeneratorPlugin | null }>('core/project-plugins.js');
    const isolatedGen = pluginsMod.contextGenerator(customId);
    assert.ok(isolatedGen !== null, 'tagged BuilderContext graph also registers the external plugin');
    assert.equal(isolatedGen.id, customId);
    assert.notEqual(isolatedGen, gen, 'tagged BuilderContext graph holds its own isolated instance');
  } finally {
    ctx.close();
  }
}));

test('external plugin core contract exports remain available and functional', async () => {
  const { beltConfig, beltConfigValue, createInstalledBelt, occurrenceMatrixMm } = await import('../../core/belt-driver/index.js');
  const { sampleBeltAtDistance, stepBeltTeeth } = await import('../../core/belt-driver/path_solver.js');
  const { gantryBeltAnswer, sizingEngine } = await import('../../core/configure-sizing.js');
  const { memberDrawingSources } = await import('../../core/generated-members.js');
  const { panelWindowMesh } = await import('../../core/profile-sweep.js');
  const { registerStepAdapter, stepAdapterFor } = await import('../../core/step-assembly/adapters/index.js');
  const { toRowMajorClean } = await import('../../core/step-assembly/step-structure.js');

  assert.equal(typeof beltConfig, 'function');
  assert.equal(typeof beltConfigValue, 'function');
  assert.equal(typeof createInstalledBelt, 'function');
  assert.equal(typeof occurrenceMatrixMm, 'function');
  assert.equal(typeof sampleBeltAtDistance, 'function');
  assert.equal(typeof stepBeltTeeth, 'function');
  assert.equal(gantryBeltAnswer(), null);
  assert.equal(sizingEngine(), null);
  assert.equal(memberDrawingSources(), null);
  const windowMesh = panelWindowMesh({ widthMm: 100, heightMm: 80, thicknessMm: 3, cornerRadiusMm: 2, holeDiaMm: 3, holes: [] }, { u: [-20, 20], v: [-15, 15] });
  assert.ok(windowMesh.indices.length > 0);
  const adapter = {
    id: 'plugin-contract-test',
    available: () => true,
    size: () => null,
    manifest: async () => ({ input: { name: 'test', sources: [], parts: [], extrusions: [], rails: [], belts: [] }, config: {}, size: null, missing: [], hidden: [] }),
  };
  registerStepAdapter('plugin-contract-test', adapter);
  assert.equal(stepAdapterFor('demo', { stepAdapter: 'plugin-contract-test' }), adapter);
  assert.equal(toRowMajorClean([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]).length, 16);
});
