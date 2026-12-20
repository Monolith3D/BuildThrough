import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PAIR_DIR, PAIR_MATRIX_FORMAT } from '../../core/pair-matrix.ts';
import {
  BUILDER_FILES,
  PAIRS_ENV,
  PROJECTS_ENV,
  PROJECT_DOCUMENT,
  configurePairs,
  configureProjects,
  pairsDir,
  takePairsOption,
} from '../../server/project_files.ts';
import { copyPairData, geometryCacheHeaders, verifyScope } from '../../pipeline/package_builder_deploy.ts';
import { buildSite, readProfile, siteHooks } from '../../scripts/site.ts';
import * as deployScope from '../../pipeline/builder_deploy_scope.ts';
import { defaultDatasetRow, registryConfig } from '../../pipeline/dataset_registry.ts';
import { resolvePath } from '../../server/files.ts';
import { serveApp } from '../server/http.support.ts';
import { surfaceRecord } from './package_builder_deploy.support.ts';
import type * as dsreg from '../../pipeline/dataset_registry.ts';

type Dict = Record<string, unknown>;

const write = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
};

function makeRegistry(ids: readonly string[]): dsreg.Registry {
  return {
    schemaVersion: 3,
    datasets: Object.fromEntries(ids.map(id => [id, {
      project: id,
      projectLabel: id,
      label: id,
      manifest: `variants/projects/${id}/manifest.json`,
      base: `variants/projects/${id}/`,
      seq: id,
      instanced: true,
      lib: `variants/projects/${id}/shared.glb`,
      appearances: `variants/projects/${id}/appearances.json`,
      derivedDir: `variants/projects/${id}/derived/`,
      derived: { bom: false, provenance: false },
    }])),
  };
}

test('project_files pairs configuration reads env and strips --pairs CLI flags', () => {
  const saved = process.env[PAIRS_ENV];
  try {
    configurePairs(null);
    assert.equal(pairsDir(), null);
    const rest = takePairsOption(['--port', '8785', '--pairs', '/tmp/example-pairs', '--readonly']);
    assert.deepEqual(rest, ['--port', '8785', '--readonly']);
    assert.equal(pairsDir(), path.resolve('/tmp/example-pairs'));
    assert.equal(BUILDER_FILES.pairs, PAIR_DIR);
  } finally {
    if (saved === undefined) delete process.env[PAIRS_ENV]; else process.env[PAIRS_ENV] = saved;
  }
});

test('copyPairData isolates audience, strips authoring notes, copies bridge assets, and refuses unsorted files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-pairs-pkg-'));
  try {
    const pairsSource = path.join(tmp, 'pairs');
    const outDir = path.join(tmp, 'bundle');
    write(path.join(pairsSource, 'alpha+beta.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'beta'],
      rules: [{ cells: { 'alpha.grade': { L: 'need' } }, reason: 'Beta needs L.' }],
      align: [{ a: { project: 'alpha', at: [0, 0, 0] }, b: { project: 'beta', at: [0, 0, 10] } }],
      extra: [{ id: 'bridge', name: 'Bridge', asset: 'parts/bridge.glb' }],
      note: 'Internal authoring note that must not ship.',
    });
    write(path.join(pairsSource, 'alpha+beta', 'parts', 'bridge.glb'), 'fake-glb-bytes');
    write(path.join(pairsSource, 'alpha+secret.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'secret'],
      rules: [{ cells: { pair: { both: 'out' } }, reason: 'Unreleased secret pair.' }],
    });
    write(path.join(pairsSource, 'alpha+secret', 'parts', 'secret.glb'), 'secret-glb-bytes');

    const registry = makeRegistry(['alpha', 'beta']);
    write(path.join(outDir, BUILDER_FILES.siteRegistry), registry);

    const written = copyPairData(outDir, registry, pairsSource);
    assert.deepEqual(written, [
      'variants/_pairs/alpha+beta.json',
      'variants/_pairs/alpha+beta/parts/bridge.glb',
    ]);
    assert.equal(fs.existsSync(path.join(outDir, 'variants/_pairs/alpha+secret.json')), false, 'unshipped pair must never be copied');
    assert.equal(fs.existsSync(path.join(outDir, 'variants/_pairs/alpha+secret/parts/secret.glb')), false);
    assert.deepEqual(copyPairData(outDir, registry, null), [], 'omitted pairs folder remains optional for legacy sites');
    assert.throws(
      () => copyPairData(outDir, registry, path.join(tmp, 'missing-pairs-dir')),
      /pairs source folder does not exist/,
      'explicitly configured missing pairs folder must fail packaging',
    );

    const shippedPair = JSON.parse(fs.readFileSync(path.join(outDir, 'variants/_pairs/alpha+beta.json'), 'utf8')) as Dict;
    assert.equal('note' in shippedPair, false, 'authoring note must be stripped');

    const shippedReg = JSON.parse(fs.readFileSync(path.join(outDir, BUILDER_FILES.siteRegistry), 'utf8')) as { pairs?: Record<string, Dict> };
    assert.deepEqual(Object.keys(shippedReg.pairs ?? {}), ['alpha+beta']);
    assert.equal(shippedReg.pairs?.['alpha+beta']?.connects, true);

    const unsortedDir = path.join(tmp, 'bad-pairs');
    write(path.join(unsortedDir, 'beta+alpha.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['beta', 'alpha'],
    });
    assert.throws(() => copyPairData(path.join(tmp, 'out-bad'), makeRegistry(['alpha', 'beta']), unsortedDir), /pair/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyScope accepts valid shipped pair files and rejects leaked or mismatched pair files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-pairs-scope-'));
  try {
    const pairsSource = path.join(tmp, 'pairs');
    const outDir = path.join(tmp, 'bundle');
    write(path.join(pairsSource, 'alpha+beta.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'beta'],
      align: [{ a: { project: 'alpha', at: [0, 0, 0] }, b: { project: 'beta', at: [0, 0, 10] } }],
    });
    const registry = makeRegistry(['alpha', 'beta']);
    write(path.join(outDir, BUILDER_FILES.siteRegistry), registry);
    write(path.join(outDir, BUILDER_FILES.settings), {
      version: 1,
      _rev: 0,
      phaseSurfaces: {
        alpha: surfaceRecord({ 'builder.configure': true }),
        beta: surfaceRecord({ 'builder.configure': true }),
      },
    });
    for (const rel of Object.keys(deployScope.SURFACE_RUNTIME_FILES)) {
      if (rel.includes('configure')) write(path.join(outDir, rel), 'runtime');
    }
    copyPairData(outDir, registry, pairsSource);

    const okViolations: string[] = [];
    verifyScope(outDir, okViolations);
    const pairViolations = okViolations.filter(v => v.includes('_pairs') || v.includes('pair'));
    assert.deepEqual(pairViolations, []);

    write(path.join(outDir, 'variants/_pairs/alpha+secret.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'secret'],
      rules: [{ cells: { pair: { both: 'out' } }, reason: 'Leaked.' }],
    });
    const leakViolations: string[] = [];
    verifyScope(outDir, leakViolations);
    assert.ok(leakViolations.some(v => v.includes('alpha+secret.json')), 'verifyScope must reject pair files naming unshipped projects');

    fs.rmSync(path.join(outDir, 'variants/_pairs/alpha+secret.json'));
    write(path.join(outDir, 'variants/_pairs/alpha+beta/parts/undeclared.glb'), 'stray-asset');
    const strayViolations: string[] = [];
    verifyScope(outDir, strayViolations);
    assert.ok(strayViolations.some(v => v.includes('undeclared.glb')), 'verifyScope must reject undeclared pair assets');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('multiple addressed pair files collapse into one immutable header rule', () => {
  const paths = ['alpha+beta', 'alpha+gamma', 'beta+gamma'].map(pair => {
    const hash = crypto.createHash('sha256').update(pair).digest('hex');
    return `variants/_pairs/${pair}.${hash}.json`;
  });
  const rules = geometryCacheHeaders(paths).split('\n').filter(line => line.startsWith('/'));
  assert.deepEqual(rules, ['/variants/_pairs/:name.:hash.json']);
});

test('site profile accepts optional pairs folder and forwards --pairs to the packager', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-site-pairs-')));
  const savedHooks = { ...siteHooks };
  const savedProjects = process.env[PROJECTS_ENV];
  try {
    write(path.join(dir, 'alpha', PROJECT_DOCUMENT), {
      format: 'builder-project-v1',
      id: 'alpha',
      registry: { project: 'alpha', projectLabel: 'Alpha', label: 'Alpha', seq: 'alpha', instanced: true, derived: {} },
      settings: {},
    });
    const profileFile = path.join(dir, 'site.json');
    write(profileFile, {
      format: 'builder-site-v1',
      pairs: './pairs',
      projects: [{ path: 'alpha' }],
    });
    assert.equal(readProfile(profileFile).pairs, './pairs');

    const badFile = path.join(dir, 'bad.json');
    write(badFile, { format: 'builder-site-v1', pairs: '', projects: [{ path: 'alpha' }] });
    assert.throws(() => readProfile(badFile), /pairs must name a pairs folder path/);

    const seenArgs: string[][] = [];
    siteHooks.packager = args => {
      seenArgs.push([...args]);
      const outIdx = args.indexOf('--out');
      if (outIdx >= 0) write(path.join(String(args[outIdx + 1]), 'bundle-manifest.json'), { datasets: ['alpha'] });
      const reportIdx = args.indexOf('--report');
      if (reportIdx >= 0) write(String(args[reportIdx + 1]), { verification: { cards: {} } });
      return 0;
    };
    const code = await buildSite(profileFile, path.join(dir, 'out'), path.join(dir, 'cache'));
    assert.equal(code, 0);
    const pairFlagIdx = seenArgs[0]?.indexOf('--pairs') ?? -1;
    assert.ok(pairFlagIdx >= 0, 'site build forwards --pairs to packager');
    assert.equal(seenArgs[0]?.[pairFlagIdx + 1], path.join(dir, 'pairs'));
  } finally {
    Object.assign(siteHooks, savedHooks);
    if (savedProjects === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = savedProjects;
    configureProjects([]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('studio_app serves configured pairs and filters registry pairs in shared mode', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-serve-pairs-')));
  const pairsSource = path.join(root, 'external-pairs');
  const savedRegistry = { ...registryConfig };
  const savedPairs = process.env[PAIRS_ENV];
  try {
    const local = (id: string): Dict => {
      const base = `variants/private/${id}/projects/${id}/`;
      return {
        ...defaultDatasetRow(id),
        manifest: `${base}manifest.json`,
        base,
        lib: `${base}shared.glb`,
        matrix: `${base}decision_matrix.json`,
        appearances: `${base}appearances.json`,
        derivedDir: `${base}derived/`,
      };
    };
    write(path.join(root, 'core/datasets.registry.json'), { schemaVersion: 3, datasets: { alpha: defaultDatasetRow('alpha') } });
    write(path.join(root, 'core/datasets.local.json'), { schemaVersion: 3, datasets: { kept: local('kept'), hidden: local('hidden') } });
    write(path.join(pairsSource, 'alpha+kept.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'kept'],
      align: [{ a: { project: 'alpha', at: [0, 0, 0] }, b: { project: 'kept', at: [0, 0, 5] } }],
    });
    write(path.join(pairsSource, 'alpha+hidden.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'hidden'],
      rules: [{ cells: { pair: { both: 'out' } }, reason: 'Hidden pair.' }],
    });
    registryConfig.BUILDER_ROOT = root;
    registryConfig.REGISTRY_PATH = path.join(root, 'core', 'datasets.registry.json');
    configurePairs(pairsSource);

    const served = await serveApp({ root, shared: ['kept'] });
    try {
      const regRes = await served.request('GET', '/variants/_registry/datasets.json');
      assert.equal(regRes.status, 200);
      assert.deepEqual(Object.keys((regRes.json.pairs as Dict | undefined) ?? {}), ['alpha+kept']);

      const allowed = await served.request('GET', '/variants/_pairs/alpha+kept.json');
      assert.equal(allowed.status, 200);
      assert.deepEqual(allowed.json.projects, ['alpha', 'kept']);

      const refused = await served.request('GET', '/variants/_pairs/alpha+hidden.json');
      assert.equal(refused.status, 403);
    } finally {
      await served.close();
    }
  } finally {
    Object.assign(registryConfig, savedRegistry);
    if (savedPairs === undefined) delete process.env[PAIRS_ENV]; else process.env[PAIRS_ENV] = savedPairs;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('copyPairData and verifyScope run cross-project validation against project matrices and manifests', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-pairs-xref-'));
  try {
    const pairsSource = path.join(tmp, 'pairs');
    const outDir = path.join(tmp, 'bundle');
    const registry = makeRegistry(['alpha', 'beta']);
    for (const id of ['alpha', 'beta']) {
      (registry.datasets[id] as Dict).matrix = `variants/projects/${id}/decision_matrix.json`;
    }
    write(path.join(outDir, BUILDER_FILES.siteRegistry), registry);
    write(path.join(outDir, 'variants/projects/alpha/manifest.json'), { v0: { parts: [{ occId: 'occ_a1' }] } });
    write(path.join(outDir, 'variants/projects/beta/manifest.json'), { v0: { parts: [{ occId: 'occ_b1' }] } });
    write(path.join(outDir, 'variants/projects/alpha/decision_matrix.json'), {
      version: 1,
      axes: [{ id: 'edge', values: [{ code: 'R' }, { code: 'S' }, { code: 'N' }] }],
      sections: [],
      rows: [],
      places: [{ id: 'edge' }],
    });
    write(path.join(outDir, 'variants/projects/beta/decision_matrix.json'), {
      version: 1,
      axes: [{ id: 'trim', values: [{ code: 'W' }, { code: 'T' }] }],
      sections: [],
      rows: [],
      places: [{ id: 'edge' }],
    });

    write(path.join(pairsSource, 'alpha+beta.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'beta'],
      rules: [
        { when: { 'alpha.edge': ['R'] }, cells: { 'beta.trim': { W: 'need' } } },
        { when: { 'alpha.edge': ['S'] }, cells: { 'beta.trim': { T: 'need' } } },
      ],
      follow: [{ target: 'beta.trim', from: 'alpha.edge', exhaustive: true }],
      align: [{ a: { project: 'alpha', place: 'edge' }, b: { project: 'beta', place: 'edge' } }],
    });
    assert.throws(
      () => copyPairData(outDir, registry, pairsSource),
      /alpha\.edge=N/,
      'copyPairData must fail loudly on non-exhaustive follow rules against project matrices',
    );

    write(path.join(pairsSource, 'alpha+beta.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'beta'],
      rules: [{ target: { project: 'alpha', occurrences: ['occ_stale'] }, cells: { pair: { both: 'out' } } }],
      align: [{ a: { project: 'alpha', place: 'edge' }, b: { project: 'beta', place: 'edge' } }],
    });
    assert.throws(
      () => copyPairData(outDir, registry, pairsSource),
      /occ_stale/,
      'copyPairData must fail loudly on stale occurrence ids against project manifests',
    );

    write(path.join(outDir, BUILDER_FILES.settings), {
      version: 1,
      _rev: 0,
      phaseSurfaces: {
        alpha: surfaceRecord({ 'builder.configure': true }),
        beta: surfaceRecord({ 'builder.configure': true }),
      },
    });
    for (const rel of Object.keys(deployScope.SURFACE_RUNTIME_FILES)) {
      if (rel.includes('configure')) write(path.join(outDir, rel), 'runtime');
    }
    write(path.join(outDir, 'variants/_pairs/alpha+beta.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'beta'],
      rules: [{ target: { project: 'alpha', occurrences: ['occ_stale'] }, cells: { pair: { both: 'out' } } }],
      align: [{ a: { project: 'alpha', place: 'edge' }, b: { project: 'beta', place: 'edge' } }],
    });
    const xrefViolations: string[] = [];
    verifyScope(outDir, xrefViolations);
    assert.ok(xrefViolations.some(v => v.includes('occ_stale')), 'verifyScope must reject stale cross-project references');

    write(path.join(pairsSource, 'alpha+beta.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'beta'],
      align: [{
        a: { project: 'alpha', at: [0, 0, 0], referenceBounds: { min: [0, 0, 0], max: [100, 10, 10], note: 'private note' } },
        b: { project: 'beta', at: [0, 0, 0] },
        span: { axis: 'x', minLengthMm: 50, note: 'private span note' },
      }],
    });
    assert.throws(
      () => copyPairData(outDir, registry, pairsSource),
      /unknown fields.*note/i,
      'copyPairData must refuse nested note fields inside align referenceBounds or span',
    );
    write(path.join(outDir, 'variants/_pairs/alpha+beta.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'beta'],
      align: [{
        a: { project: 'alpha', at: [0, 0, 0], referenceBounds: { min: [0, 0, 0], max: [100, 10, 10], note: 'private note' } },
        b: { project: 'beta', at: [0, 0, 0] },
        span: { axis: 'x', minLengthMm: 50, note: 'private span note' },
      }],
    });
    const nestedNoteViolations: string[] = [];
    verifyScope(outDir, nestedNoteViolations);
    assert.ok(nestedNoteViolations.some(v => v.includes('unknown fields') && v.includes('note')), 'verifyScope must reject nested note fields');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('studio_app shared preview strips authoring notes and refuses mismatched pair contents', async () => {
  const root = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-serve-pairs-sec-')));
  const pairsSource = path.join(root, 'external-pairs');
  const savedRegistry = { ...registryConfig };
  const savedPairs = process.env[PAIRS_ENV];
  try {
    const local = (id: string): Dict => {
      const base = `variants/private/${id}/projects/${id}/`;
      return {
        ...defaultDatasetRow(id),
        manifest: `${base}manifest.json`,
        base,
        lib: `${base}shared.glb`,
        matrix: `${base}decision_matrix.json`,
        appearances: `${base}appearances.json`,
        derivedDir: `${base}derived/`,
      };
    };
    write(path.join(root, 'core/datasets.registry.json'), { schemaVersion: 3, datasets: { alpha: defaultDatasetRow('alpha') } });
    write(path.join(root, 'core/datasets.local.json'), { schemaVersion: 3, datasets: { kept: local('kept'), hidden: local('hidden') } });
    write(path.join(pairsSource, 'alpha+kept.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'kept'],
      align: [{ a: { project: 'alpha', at: [0, 0, 0] }, b: { project: 'kept', at: [0, 0, 5] } }],
      note: 'Internal authoring note that must not appear in shared preview.',
    });
    write(path.join(pairsSource, 'alpha+spoofed.json'), {
      format: PAIR_MATRIX_FORMAT,
      projects: ['alpha', 'hidden'],
      rules: [{ cells: { pair: { both: 'out' } }, reason: 'Hidden project detail.' }],
    });
    registryConfig.BUILDER_ROOT = root;
    registryConfig.REGISTRY_PATH = path.join(root, 'core', 'datasets.registry.json');
    configurePairs(pairsSource);

    const served = await serveApp({ root, shared: ['kept'] });
    try {
      const valid = await served.request('GET', '/variants/_pairs/alpha+kept.json');
      assert.equal(valid.status, 200);
      assert.equal('note' in valid.json, false, 'shared preview must strip authoring notes from pair matrices');

      write(path.join(pairsSource, 'alpha+kept.json'), {
        format: PAIR_MATRIX_FORMAT,
        projects: ['alpha', 'hidden'],
        rules: [{ cells: { pair: { both: 'out' } }, reason: 'Mismatched payload mentioning hidden.' }],
      });
      const mismatched = await served.request('GET', '/variants/_pairs/alpha+kept.json');
      assert.equal(mismatched.status, 403, 'shared preview must refuse a pair file whose contents disagree with its filename');

      write(path.join(pairsSource, 'alpha+kept.json'), {
        format: PAIR_MATRIX_FORMAT,
        projects: ['alpha', 'kept'],
        align: [{
          a: { project: 'alpha', at: [0, 0, 0], referenceBounds: { min: [0, 0, 0], max: [100, 10, 10], note: 'leaked nested note' } },
          b: { project: 'kept', at: [0, 0, 5] },
          span: { axis: 'x', minLengthMm: 50, note: 'leaked span note' },
        }],
      });
      const nestedNoteServed = await served.request('GET', '/variants/_pairs/alpha+kept.json');
      assert.equal(nestedNoteServed.status, 403, 'shared preview must refuse a pair file with nested note fields');
    } finally {
      await served.close();
    }
  } finally {
    Object.assign(registryConfig, savedRegistry);
    if (savedPairs === undefined) delete process.env[PAIRS_ENV]; else process.env[PAIRS_ENV] = savedPairs;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
