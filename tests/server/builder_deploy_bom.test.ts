// A deployed bundle ships the derived BOM for every project it offers.
//
// The Assemble island's stage tracker lists BOM items and nothing else, so a
// bundle whose scope withheld derived/bom.json with Download came up with an
// empty tracker while it packaged, verified and deployed without an error.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as deployScope from '../../pipeline/builder_deploy_scope.ts';
import * as dsreg from '../../pipeline/dataset_registry.ts';
import * as packager from '../../pipeline/package_builder_deploy.ts';

const DATASET = 'alpha';
const BASE = `variants/projects/${DATASET}/`;

/** A derived BOM document, with the lists the tests count. */
interface BomDoc { occurrences?: Record<string, unknown>; data?: unknown[] }

function writeJson(target: string, value: unknown): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(value, null, 2) + '\n');
}

test('the scope keeps the BOM where Download is withheld', () => {
  const row = {
    project: DATASET, seq: DATASET, base: BASE, manifest: BASE + 'manifest.json', lib: BASE + 'shared.glb',
    appearances: BASE + 'appearances.json', form: BASE + 'form.json', derivedDir: BASE + 'derived/',
    derived: { bom: true, provenance: true },
  };
  const state: Record<string, boolean> = {};
  for (const surface of deployScope.projectSurfaces()) state[surface] = true;
  state['builder.download'] = false;
  const scoped = deployScope.scopeDatasetRow(row, state) as { derived: Record<string, boolean> };
  assert.ok(scoped.derived.bom, 'the stage tracker reads the BOM, so a bundle without Download still declares it');
  assert.ok(!scoped.derived.provenance, 'provenance is the Download surface data and does ride with it');
});

test('the bundle carries a BOM with a non-empty occurrence map', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-deploy-bom-'));
  const originalRoot = packager.packagerConfig.ROOT;
  const originalPaths = packager.packagerHooks.datasetPaths;
  try {
    const project = path.join(root, 'variants', 'projects', DATASET);
    writeJson(path.join(project, 'manifest.json'), { project: DATASET });
    fs.writeFileSync(path.join(project, 'shared.glb'), 'glb');
    writeJson(path.join(project, 'appearances.json'), { materials: [] });
    writeJson(path.join(project, 'derived', 'bom.json'), {
      schemaVersion: 2, data: [{ id: 'row1', name: 'M3x8 SHCS', qty: 4 }], occurrences: { 'occ|a1': 'row1', 'occ|a2': 'row1' }, rules: {},
    });
    writeJson(path.join(project, 'derived', 'provenance.json'), { sources: [] });
    const row = {
      project: DATASET, seq: DATASET, base: BASE, manifest: BASE + 'manifest.json', lib: BASE + 'shared.glb',
      appearances: BASE + 'appearances.json', derivedDir: BASE + 'derived/', derived: { bom: true, provenance: false },
    };
    const registry = { datasets: { [DATASET]: row } } as unknown as dsreg.Registry;
    const fake = new dsreg.DatasetPaths({
      id: DATASET, row, root: project,
      manifest: path.join(project, 'manifest.json'), glb: path.join(project, 'shared.glb'),
      matrix: null, form: null, appearances: path.join(project, 'appearances.json'), derivedDir: path.join(project, 'derived'),
    });
    const out = path.join(root, 'out');
    packager.packagerConfig.ROOT = root;
    packager.packagerHooks.datasetPaths = () => fake;
    const copied = await packager.copyProjectData(out, registry, { bundleSettings: {} });
    assert.ok(copied.includes(BASE + 'derived/bom.json'), 'the BOM must reach the bundle');
    const shipped = JSON.parse(fs.readFileSync(path.join(out, BASE, 'derived', 'bom.json'), 'utf8')) as BomDoc;
    assert.ok(Object.keys(shipped.occurrences ?? {}).length, 'the deployed BOM lost its occurrence map, which is what the stage tracker reads');
    assert.ok((shipped.data ?? []).length, 'the deployed BOM lost its item rows');
  } finally {
    packager.packagerConfig.ROOT = originalRoot;
    packager.packagerHooks.datasetPaths = originalPaths;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
