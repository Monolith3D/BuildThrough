// A deploy bundle ships no internal working text.
//
// The compiler removes the comments of the TypeScript it emits (tsconfig.json
// removeComments), and the deploy policy's internalTextLeaks scans the whole
// text of every shipped file for internal wording.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as dataAssets from '../../pipeline/builder_data_assets.ts';
import * as deployPolicy from '../../pipeline/builder_deploy_policy.ts';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import { NO_PRIVATE_TERMS, pinPrivateTerms } from '../../pipeline/private_terms.ts';
import { InputError } from '../../server/errors.ts';

// The generic patterns only: a checkout's private term list is tested where it is kept.
pinPrivateTerms(NO_PRIVATE_TERMS);

// Fixtures the repository boundary scan would flag are assembled from pieces.
const j = (...pieces: string[]): string => pieces.join('');
const MAINT = j('maint', 'ainer');
const RUL = j('rul', 'ing');

test('internal text patterns catch working notes', () => {
  const cases: Record<string, string> = {
    'maintainer reference': j('the ', MAINT, ' asked for a wider frame'),
    'work marker': 'TODO: split this stage',
    'working date': 'settled 2026-09-05',
    'tester reference': 'a tester reported low contrast',
    [j(RUL, ' reference')]: j('per the ', RUL, ' above'),
    [j('review', ' lane')]: j('built in la', 'ne-bundle-comments'),
    'unshipped document': 'seeded from Sample_Configurator.xlsx',
  };
  for (const [expected, text] of Object.entries(cases)) {
    const found = deployPolicy.internalTextLeaks('core/example.js', text);
    assert.ok(found.some(([reason]) => reason.startsWith(expected)), JSON.stringify([expected, text, found]));
  }
});

test('internal text patterns leave shipped wording alone', () => {
  for (const [relative, text] of [
    ['core/build-lanes.js', 'const lane=lanes[0]; return canonicalBuildConfig(lane);'],
    ['core/studio.css', '.timeline-steps-lane .timeline-lane-label{ color:var(--txt); }'],
    ['core/progress-constants.js', "export const BUNDLE_VERSION = '2026-09-04a';"],
    ['variants/projects/example/decision_matrix.json', '{"material": "Kit", "url": "https://example.invalid"}'],
  ] as const) {
    assert.deepEqual(deployPolicy.internalTextLeaks(relative, text), [], `${relative}: ${text}`);
  }
});

test('stripping internal JSON fields removes only the declared paths', () => {
  const document = {
    format: 'monolith-smart-objects-v1',
    descriptors: {
      'example/z-belt-v1': {
        kind: 'belt', model: 'z-belt',
        provenance: { model: 'a measurement record that never ships' },
        stateNotes: { slack: 'a working note on the slack state' },
        states: { slack: { bend: 1 } },
      },
      'example/z-belt-lf-v1': {
        extends: 'example/z-belt-v1',
        placement: { note: 'a working note on the placement', anchors: ['a'] },
      },
    },
  };
  // The two descriptors the assertions below read from the pruned copy.
  type Pruned = { descriptors: { 'example/z-belt-v1': { states: unknown }; 'example/z-belt-lf-v1': { placement: unknown } } };
  const [pruned, removed] = deployPolicy.stripInternalJsonFields('variants/projects/example/smart_objects.json', document) as [Pruned, string[]];
  assert.deepEqual(removed, [
    'descriptors/example/z-belt-lf-v1/placement/note',
    'descriptors/example/z-belt-v1/provenance',
    'descriptors/example/z-belt-v1/stateNotes',
  ]);
  assert.deepEqual(pruned.descriptors['example/z-belt-v1'].states, { slack: { bend: 1 } });
  assert.deepEqual(pruned.descriptors['example/z-belt-lf-v1'].placement, { anchors: ['a'] });
  // The source document is never mutated: the packager still copies from it.
  assert.ok('provenance' in document.descriptors['example/z-belt-v1']);

  const [matrix, matrixRemoved] = deployPolicy.stripInternalJsonFields('variants/projects/example/decision_matrix.json', { source: 'Sample_Configurator.xlsx', rows: [1] });
  assert.deepEqual(matrixRemoved, ['source']);
  assert.deepEqual(matrix, { rows: [1] });
  const [form, formRemoved] = deployPolicy.stripInternalJsonFields('variants/_forms/example.json', { questionProtocol: { q_009: { use: 'TODO: what this question is for' } }, questions: [] });
  assert.deepEqual(formRemoved, ['questionProtocol']);
  assert.deepEqual(form, { questions: [] });
  // A path with no declared fields is copied through untouched.
  const [same, sameRemoved] = deployPolicy.stripInternalJsonFields('variants/projects/example/manifest.json', { source: 'keep' });
  assert.deepEqual(sameRemoved, []);
  assert.deepEqual(same, { source: 'keep' });
});

test('verify refuses a shipped authoring-only field', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-verify-authoring-'));
  try {
    // A content-addressed data file is judged by the logical path its policy names.
    const logical = 'variants/projects/example/sizing.json';
    const physical = 'variants/projects/example/sizing.0123abcd.json';
    const logicalPaths = new Map([[physical, logical]]);
    const sizing = { schema: 1, baselineMm: 300, containers: {}, parts: {}, belts: {} };
    fs.mkdirSync(path.join(out, 'variants', 'projects', 'example'), { recursive: true });
    fs.writeFileSync(path.join(out, physical), JSON.stringify({ ...sizing, note: 'how these rules were derived' }));
    const leaked: string[] = [];
    packager.verifyTextPrivacy(out, leaked, logicalPaths);
    assert.deepEqual(leaked, [`authoring-only JSON field shipped: ${physical}:note`]);
    fs.writeFileSync(path.join(out, physical), JSON.stringify(sizing));
    const clean: string[] = [];
    packager.verifyTextPrivacy(out, clean, logicalPaths);
    assert.deepEqual(clean, []);
    const matrix = { version: 1, axes: [], rows: [{ id: 'cable', occurrences: ['cable'] }, { id: 'frame', background: ['post'], note: 'why Configure does not draw the post' }] };
    assert.deepEqual(deployPolicy.stripInternalJsonFields('variants/projects/example/decision_matrix.json', matrix), [{ ...matrix, rows: [matrix.rows[0], { id: 'frame', background: ['post'] }] }, ['rows/1/note']]);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('path helpers, fnmatch, provenance stripping, leak detectors, forbidden paths, and importmap parsing', () => {
  assert.equal(deployPolicy.pathName('a/b/file.js'), 'file.js');
  assert.equal(deployPolicy.pathName('./file.js/'), 'file.js');
  assert.equal(deployPolicy.pathName(''), '');
  assert.equal(deployPolicy.pathSuffix('archive.tar.gz'), '.gz');
  assert.equal(deployPolicy.pathSuffix('..'), '');
  assert.equal(deployPolicy.pathSuffix('.hidden'), '');
  assert.equal(deployPolicy.pathStem('archive.tar.gz'), 'archive.tar');
  assert.equal(deployPolicy.pathStem('..'), '..');
  assert.equal(deployPolicy.pathStem('.hidden'), '.hidden');

  assert.equal(deployPolicy.fnmatch('core/a.js', 'core/*.js'), true);
  assert.equal(deployPolicy.fnmatch('core/a.js', 'core/?.js'), true);
  assert.equal(deployPolicy.fnmatch('core/ab.js', 'core/?.js'), false);
  assert.equal(deployPolicy.fnmatch('a', '[abc]'), true);
  assert.equal(deployPolicy.fnmatch('d', '[abc]'), false);
  assert.equal(deployPolicy.fnmatch('d', '[!abc]'), true);
  assert.equal(deployPolicy.fnmatch('a', '[!abc]'), false);
  assert.equal(deployPolicy.fnmatch('^', '[^a]'), true);
  assert.equal(deployPolicy.fnmatch(']', '[]]'), true);
  assert.equal(deployPolicy.fnmatch('[abc', '[abc'), true);
  assert.equal(deployPolicy.fnmatch('a.b+c(1)', 'a.b+c(1)'), true);

  // Multiline leak line numbering, allowlist containment, and private term problem reporting.
  assert.deepEqual(deployPolicy.internalTextLeaks('core/a.js', 'clean\nline 2\nTODO: fix'), [['work marker ("TODO")', 3]]);
  assert.deepEqual(deployPolicy.internalTextLeaks('NOTICE.txt', 'See CONTRIBUTING.md for terms'), []);
  assert.deepEqual(deployPolicy.internalTextLeaks('vendor/three/a.js', 'TODO: upstream'), []);
  assert.deepEqual(deployPolicy.internalTextLeaks('assets/vendor/a.js', 'TODO: upstream'), []);
  assert.deepEqual(deployPolicy.internalTextLeaks('THIRD_PARTY_LICENSE.txt', 'TODO: notice'), []);
  assert.deepEqual(deployPolicy.internalTextLeaks('NOTICE.txt', 'CONTRIBUTING.md.md'), [['unshipped document ("CONTRIBUTING.md.md")', 1]]);
  pinPrivateTerms({ source: 'synthetic', text: [], paths: [], problems: ['bad private terms'] });
  try {
    assert.deepEqual(deployPolicy.internalTextLeaks('core/clean.js', 'plain'), [['bad private terms', 0]]);
  } finally {
    pinPrivateTerms(NO_PRIVATE_TERMS);
  }

  // Provenance key pruning traverses nested objects and arrays without mutating input.
  const beltDoc = {
    source: 'cad',
    belts: [{ id: 'a', note: 'internal', nested: { lineage: 'x', keep: 1 } }],
    measurementArtifacts: ['m1'],
  };
  const [prunedBelt, removedBelt] = deployPolicy.stripProvenanceJsonKeys('variants/projects/sample/xy_belt_paths.json', beltDoc);
  assert.deepEqual(removedBelt, ['belts/0/nested/lineage', 'belts/0/note', 'measurementArtifacts', 'source']);
  assert.deepEqual(prunedBelt, { belts: [{ id: 'a', nested: { keep: 1 } }] });
  assert.equal(beltDoc.source, 'cad');
  assert.deepEqual(deployPolicy.stripProvenanceJsonKeys('core/other.json', beltDoc), [beltDoc, []]);
  assert.deepEqual(deployPolicy.shippedAuthoringFields('variants/projects/sample/xy_belt_paths.json', beltDoc), removedBelt);

  // Local path and credential scanners report exact labels and 1-based lines.
  const localSample = ['ok', j('C:', '\\dev\\file.txt'), j('/', 'Users', '/alice/work'), j('/', 'home', '/bob/repo'), 'prefixC:\\not-start'].join('\n');
  assert.deepEqual(deployPolicy.localTextLeaks(localSample), [['local-path', 2], ['local-path', 3], ['local-path', 4]]);

  const credSample = [
    j('-----', 'BEGIN RSA ', 'PRIVATE KEY', '-----'),
    j('g', 'hp_', 'a'.repeat(36)),
    j('s', 'k-proj-', 'b'.repeat(24)),
    j('AK', 'IA', '0123456789ABCDEF'),
    j('xo', 'xb-1234567890-abc'),
  ].join('\n');
  assert.deepEqual(deployPolicy.publicCredentialLeaks(credSample), [
    ['private key', 1],
    ['GitHub token', 2],
    ['OpenAI API key', 3],
    ['AWS access key', 4],
    ['Slack token', 5],
  ]);

  // Forbidden bundle paths catch leading-dot files, uppercase suffixes, extensions, names, and path segments.
  assert.equal(deployPolicy.forbiddenBundlePathReason('./studio.html'), 'forbidden bundle file');
  assert.equal(deployPolicy.forbiddenBundlePathReason('///studio.html'), 'forbidden bundle file');
  assert.equal(deployPolicy.forbiddenBundlePathReason('./.bak'), 'forbidden bundle suffix');
  assert.equal(deployPolicy.forbiddenBundlePathReason('.bak'), 'forbidden bundle suffix');
  assert.equal(deployPolicy.forbiddenBundlePathReason('core/foo.TEST.TS'), 'forbidden bundle suffix');
  assert.equal(deployPolicy.forbiddenBundlePathReason('docs/part.STEP'), 'forbidden bundle extension');
  assert.equal(deployPolicy.forbiddenBundlePathReason('a\\authoring\\tool.js'), 'forbidden bundle path');
  assert.equal(deployPolicy.forbiddenBundlePathReason('variants/projects/demo/manifest.json'), null);
  for (const diagPath of [
    'diagnostics/status.json', 'DIAGNOSTICS/status.json', 'reports/site.json', 'audit/check.json', 'known-issues.json',
    'variants/internal-issues.json', 'ui-issues.json', 'stale-cards.json', 'site.report.json',
    'variants/projects/demo/thumbnail.json',
  ]) {
    assert.ok(deployPolicy.forbiddenBundlePathReason(diagPath), `expected diagnostic path to be refused: ${diagPath}`);
  }

  // Importmap parsing handles valid, single-quoted, malformed, and missing tags.
  assert.deepEqual(deployPolicy.importmapImports("<script type='importmap'>{\"imports\":{\"three\":\"./t.js\"}}</script>"), { three: './t.js' });
  assert.deepEqual(deployPolicy.importmapImports('<script type="importmap">{bad json}</script>'), {});
  assert.deepEqual(deployPolicy.importmapImports('<script type="importmap">{"imports":123}</script>'), {});
  assert.deepEqual(deployPolicy.importmapImports('<html></html>'), {});
});

test('packaging refuses internal pipeline diagnostics in shipped UI text, JSON data and bundle manifests', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-verify-diagnostics-'));
  try {
    fs.mkdirSync(path.join(out, 'builder'), { recursive: true });
    fs.mkdirSync(path.join(out, 'variants'), { recursive: true });
    fs.writeFileSync(path.join(out, 'builder', 'notice.js'),
      'export const id = "internal-issues", msg = "Internal UI issue list: stale thumbnail detected after skipped capture";\n');
    fs.writeFileSync(path.join(out, 'variants', 'state.json'),
      JSON.stringify({ ok: true, nested: { STALE_CARDS: ['demo'], knownIssues: ['capture skipped'] } }));
    fs.writeFileSync(path.join(out, 'variants', 'escaped.json'),
      '{"message":"stale thumbna\\u0069l","fallback":"Thumbnail capture failed. Using the previous image.","skip":"Thumbnail capture skipped"}');
    const found: string[] = [];
    packager.verifyTextPrivacy(out, found);
    assert.ok(found.some(v => v.includes('pipeline diagnostic wording') && v.includes('builder/notice.js')), found.join(' | '));
    assert.ok(found.some(v => v.includes('internal pipeline diagnostic JSON field shipped: variants/state.json:nested/STALE_CARDS')), found.join(' | '));
    assert.ok(found.some(v => v.includes('internal pipeline diagnostic JSON field shipped: variants/state.json:nested/knownIssues')), found.join(' | '));
    assert.ok(found.some(v => v.includes('stale thumbnail') && v.includes('variants/escaped.json (decoded JSON)')), found.join(' | '));
    assert.ok(found.some(v => v.includes('capture failed') && v.includes('variants/escaped.json')), found.join(' | '));
    assert.ok(found.some(v => v.includes('capture skipped') && v.includes('variants/escaped.json')), found.join(' | '));

    fs.writeFileSync(path.join(out, 'builder', 'notice.js'),
      'export const msg = "The bill of materials could not be fetched for this build.";\n');
    fs.writeFileSync(path.join(out, 'variants', 'state.json'), JSON.stringify({ datasets: ['demo'] }));
    fs.rmSync(path.join(out, 'variants', 'escaped.json'));
    const clean: string[] = [];
    packager.verifyTextPrivacy(out, clean);
    assert.deepEqual(clean, [], 'user-facing bundle error messages remain allowed');

    const rows = packager.manifest(out);
    fs.writeFileSync(path.join(out, packager.MANIFEST_NAME), JSON.stringify({
      schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: ['demo'], files: rows, staleCards: ['demo'],
    }));
    const manifestViolations: string[] = [];
    packager.verifyManifest(out, manifestViolations);
    assert.ok(manifestViolations.some(v => v.includes(`unexpected ${packager.MANIFEST_NAME} fields`)), manifestViolations.join(' | '));
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('sealing Builder data refuses a broken or directory symlink among the data sources', () => {
  for (const [name, link] of [['broken.json', (dir: string) => path.join(dir, 'missing.json')], ['folder.json', (dir: string) => fs.mkdtempSync(path.join(dir, 'outside-'))]] as const) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-seal-link-'));
    try {
      const root = path.join(dir, 'bundle'), data = path.join(root, 'variants', '_sequence');
      fs.mkdirSync(data, { recursive: true });
      for (const page of ['builder.html', 'index.html']) fs.writeFileSync(path.join(root, page), '<html><head></head><body></body></html>');
      fs.writeFileSync(path.join(data, 'sample.json'), '{"value":1}');
      fs.symlinkSync(link(dir), path.join(data, name));
      assert.throws(() => dataAssets.seal(root), (error: unknown) => error instanceof InputError && error.message === 'linked Builder data source', name);
      assert.ok(fs.existsSync(path.join(data, 'sample.json')), `${name}: a refused seal moves nothing`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
