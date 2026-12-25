// Synthetic derived-data generation and atomic-apply checks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as bom from '../../pipeline/bom_items.ts';
import * as derived from '../../pipeline/refresh_derived_data.ts';
import { FileSystemError } from '../../server/errors.ts';
import { resolvePath } from '../../server/files.ts';
import { at, got } from '../../server/checked.ts';

interface FixturePart { geomId: string; componentId: string; comp: string; m: number[]; c: number[]; occId?: string }
interface FixtureManifest { assembly: { parts: FixturePart[] } }
interface BomRow { name: string; quantity: number; kind: string }
interface BomDoc { schemaVersion: number; data: BomRow[]; occurrences: Record<string, unknown>; rules: unknown }
interface ProvenanceDoc {
  artifacts: { bom: { sha256: string } };
  sources: { manifest: { path: string }; geometry: { sha256: string }; faceGroups: { path: string } };
}

// The app types a built BOM as a plain record: name the keys this file reads.
function asBom(doc: unknown): BomDoc {
  return doc as BomDoc;
}

function manifest(): FixtureManifest {
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return { assembly: { parts: [
    { geomId: 'geom_a', componentId: 'component_a', comp: 'Sample Part', m: matrix, c: [0, 0, 0] },
    { geomId: 'geom_a', componentId: 'component_a', comp: 'Sample Part', m: matrix, c: [1, 0, 0] },
    { geomId: 'geom_b', componentId: 'component_b', comp: 'Second Part', m: matrix, c: [0, 1, 0] },
  ] } };
}

function withTemp(prefix: string, action: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    action(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function syntheticSources(root: string, manifestDoc: unknown = manifest()): [string, string] {
  const manifestPath = path.join(root, 'manifest.json');
  const glbPath = path.join(root, 'shared.glb');
  fs.writeFileSync(manifestPath, JSON.stringify(manifestDoc));
  fs.writeFileSync(glbPath, 'synthetic geometry');
  return [manifestPath, glbPath];
}

test('bom and provenance', () => {
  const doc = asBom(derived.bomDocument(manifest()));
  assert.equal(doc.schemaVersion, 2);
  assert.deepEqual(doc.data.map(row => [row.name, row.quantity, row.kind]), [['Sample Part', 2, 'part'], ['Second Part', 1, 'part']]);
  assert.deepEqual(new Set(Object.keys(doc)), new Set(['schemaVersion', 'data', 'occurrences', 'rules']));
  // RULES_VERSION, not a literal: the echo carries whatever version the rules are at.
  assert.deepEqual(doc.rules, { version: bom.RULES_VERSION, ignoreComponents: [], aliases: {} });
  withTemp('builder-derived-', root => {
    const [manifestPath, glbPath] = syntheticSources(root);
    const bomPath = path.join(root, 'bom.json');
    derived.writeJson(bomPath, doc);
    assert.ok(!fs.readFileSync(bomPath).includes('\r\n'));
    const provenance = derived.provenanceDocument('sample-project', { manifestPath, glbPath, artifacts: new Map([['bom', bomPath]]) });
    const provenancePath = path.join(root, 'provenance.json');
    derived.writeJson(provenancePath, provenance);
    const issues = derived.validateGenerated('sample-project', {
      manifestPath, glbPath, artifacts: new Map([['bom', bomPath], ['provenance', provenancePath]]),
    });
    assert.deepEqual(issues, []);
  });
});

test('bom rules beside the manifest shape the generated bom and its validation', () => {
  const parts = manifest().assembly.parts;
  [at(parts, 0).occId, at(parts, 1).occId, at(parts, 2).occId] = ['occ_a1', 'occ_a2', 'occ_b1'];
  at(parts, 2).comp = 'Old Name';
  withTemp('builder-derived-rules-', root => {
    const [manifestPath, glbPath] = syntheticSources(root, { assembly: { parts } });
    fs.writeFileSync(path.join(root, 'bom_rules.json'), JSON.stringify({
      version: 1, ignoreComponents: ['Sample Part'], aliases: { 'Old Name': 'New Name' },
      note: 'fixture note that must not be echoed',
    }));
    const generated = derived.generateDatasetArtifacts('sample-project', {
      row: { derived: { bom: true, provenance: true } }, manifestPath, glbPath, outputDir: path.join(root, 'generated'),
    });
    const generatedBom = got(generated, 'bom');
    const doc = derived.readJson(generatedBom) as BomDoc;
    assert.deepEqual(doc.data.map(row => [row.name, row.quantity]), [['New Name', 1]], 'the ignored component is gone, the alias applied');
    assert.deepEqual(Object.keys(doc.occurrences), ['occ_b1'], 'ignored occurrences are absent from the map');
    assert.deepEqual(doc.rules, { version: 1, ignoreComponents: ['Sample Part'], aliases: { 'Old Name': 'New Name' } });
    assert.deepEqual(derived.validateGenerated('sample-project', { manifestPath, glbPath, artifacts: new Map(generated) }), []);
    // A bundle ships the derived files without bom_rules.json: the echo carries the rules through validation.
    const bundle = path.join(root, 'bundle');
    fs.mkdirSync(bundle);
    const bundleManifest = path.join(bundle, 'manifest.json');
    const bundleGlb = path.join(bundle, 'shared.glb');
    fs.copyFileSync(manifestPath, bundleManifest);
    fs.copyFileSync(glbPath, bundleGlb);
    const bundleBom = path.join(bundle, 'bom.json');
    fs.copyFileSync(generatedBom, bundleBom);
    assert.deepEqual(derived.validateGenerated('sample-project', { manifestPath: bundleManifest, glbPath: bundleGlb, artifacts: new Map([['bom', bundleBom]]), packaged: true }), []);
    // ... and a stale bom (rules changed since) is caught where the rules file exists.
    fs.writeFileSync(path.join(root, 'bom_rules.json'), JSON.stringify({ version: 1, ignoreComponents: [], aliases: {} }));
    assert.deepEqual(derived.validateGenerated('sample-project', { manifestPath, glbPath, artifacts: new Map([['bom', generatedBom]]) }),
      ['sample-project: BOM does not match manifest']);
    // Rules that are gone are no rules: a source is not held against the ones its old list names.
    fs.unlinkSync(path.join(root, 'bom_rules.json'));
    assert.deepEqual(derived.validateGenerated('sample-project', { manifestPath, glbPath, artifacts: new Map([['bom', generatedBom]]) }),
      ['sample-project: BOM does not match manifest']);
    fs.writeFileSync(path.join(root, 'bom_rules.json'), '{"ignoreComponents": "not-a-list"}');
    const issues = derived.validateGenerated('sample-project', { manifestPath, glbPath, artifacts: new Map([['bom', generatedBom]]) });
    assert.ok(issues[0]?.startsWith('sample-project: BOM rules invalid'));
  });
});

test('a body the decision matrix says the CAD draws twice is on no parts list, and the check knows it', () => {
  withTemp('builder-derived-twice-', root => {
    const [manifestPath, glbPath] = syntheticSources(root), listed = (): string[] => Object.keys((derived.readJson(got(derived.generateDatasetArtifacts('sample-project', { row: { derived: { bom: true, provenance: false } }, manifestPath, glbPath, outputDir: path.join(root, 'generated') }), 'bom')) as BomDoc).occurrences), [twice = '', ...others] = listed();
    fs.writeFileSync(path.join(root, 'decision_matrix.json'), JSON.stringify({ rows: [{ id: 'all', occurrences: [twice, ...others], duplicates: [twice] }] }));
    assert.deepEqual(listed(), others);
    assert.deepEqual(derived.validateGenerated('sample-project', { manifestPath, glbPath, artifacts: new Map([['bom', path.join(root, 'generated', 'bom.json')]]) }), []);
  });
});

test('a provenance override hashes the live unselected artifact', () => {
  withTemp('builder-derived-provenance-only-', root => {
    const [manifestPath, glbPath] = syntheticSources(root);
    const liveBom = path.join(root, 'live', 'bom.json');
    fs.mkdirSync(path.dirname(liveBom));
    fs.writeFileSync(liveBom, JSON.stringify(derived.bomDocument(manifest()), null, 4));
    const generated = derived.generateDatasetArtifacts('sample-project', {
      row: { derived: { bom: true, provenance: true } }, manifestPath, glbPath, outputDir: path.join(root, 'generated'),
      provenanceArtifactOverrides: new Map([['bom', liveBom]]),
    });
    const provenance = derived.readJson(got(generated, 'provenance')) as ProvenanceDoc;
    assert.equal(provenance.artifacts.bom.sha256, derived.sha256(liveBom));
    assert.notEqual(derived.sha256(liveBom), derived.sha256(got(generated, 'bom')));
    const authoritative = new Map(generated);
    authoritative.set('bom', liveBom);
    assert.deepEqual(derived.validateGenerated('sample-project', {
      manifestPath, glbPath, artifacts: authoritative, validateContent: new Set(['provenance']),
    }), []);
  });
});

test('provenance can name publishable sources', () => {
  withTemp('builder-derived-source-labels-', root => {
    const intake = path.join(root, 'private', 'intake');
    fs.mkdirSync(intake, { recursive: true });
    const [manifestPath, glbPath] = syntheticSources(intake);
    fs.writeFileSync(path.join(intake, 'face_groups.json'), '{}\n');
    const live = path.join(root, 'publishable', 'sample');
    const generated = derived.generateDatasetArtifacts('sample-project', {
      row: { derived: { bom: true, provenance: true } }, manifestPath, glbPath, outputDir: path.join(root, 'generated'),
      provenanceSourcePaths: new Map([
        ['manifest', path.join(live, 'manifest.json')],
        ['geometry', path.join(live, 'shared.glb')],
        ['faceGroups', path.join(live, 'face_groups.json')],
      ]),
    });
    const provenance = derived.readJson(got(generated, 'provenance')) as ProvenanceDoc;
    const posix = (target: string): string => resolvePath(target).split(path.sep).join('/');
    assert.equal(provenance.sources.manifest.path, posix(path.join(live, 'manifest.json')));
    assert.equal(provenance.sources.geometry.sha256, derived.sha256(glbPath));
    assert.equal(provenance.sources.faceGroups.path, posix(path.join(live, 'face_groups.json')));
  });
});

test('atomic apply and rollback', () => {
  withTemp('builder-derived-apply-', root => {
    const first = path.join(root, 'live', 'first.json');
    const second = path.join(root, 'live', 'second.json');
    const sourceFirst = path.join(root, 'generated', 'first.json');
    const sourceSecond = path.join(root, 'generated', 'second.json');
    fs.mkdirSync(path.dirname(first), { recursive: true });
    fs.mkdirSync(path.dirname(sourceFirst), { recursive: true });
    fs.writeFileSync(first, 'old-first');
    fs.writeFileSync(sourceFirst, 'new-first');
    fs.writeFileSync(sourceSecond, 'new-second');
    const rows = [
      { dataset: 'sample-project', name: 'bom', target: first, targetPath: first, generated: sourceFirst },
      { dataset: 'sample-project', name: 'provenance', target: second, targetPath: second, generated: sourceSecond },
    ];
    assert.equal(derived.applyGenerated(rows).length, 2);
    assert.equal(fs.readFileSync(first, 'utf8'), 'new-first');
    assert.equal(fs.readFileSync(second, 'utf8'), 'new-second');
    assert.ok(!fs.readdirSync(path.join(root, 'live')).some(name => name.endsWith('.bak')));

    fs.writeFileSync(first, 'old-first');
    fs.unlinkSync(second);
    const realReplace = derived.refreshHooks.replace;
    let calls = 0;
    derived.refreshHooks.replace = (source: string, target: string): void => {
      calls += 1;
      if (calls === 2) throw new FileSystemError('injected replace failure');
      realReplace(source, target);
    };
    try {
      assert.throws(() => derived.applyGenerated(rows), (error: unknown) => error instanceof FileSystemError && error.message.includes('injected'));
    } finally {
      derived.refreshHooks.replace = realReplace;
    }
    assert.equal(fs.readFileSync(first, 'utf8'), 'old-first');
    assert.ok(!fs.existsSync(second));
  });
});

test('refreshing one artifact refreshes provenance with it', () => {
  const declared = { bom: true, provenance: true };
  assert.deepEqual(new Set(derived.selectedArtifacts(['bom'], declared)), new Set(['bom', 'provenance']));
  assert.deepEqual(derived.selectedArtifacts(['provenance'], declared), ['provenance']);
  assert.deepEqual(derived.selectedArtifacts(['bom'], { bom: true }), ['bom']);
});
