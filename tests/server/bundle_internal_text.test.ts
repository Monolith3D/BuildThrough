// No internal wording reaches the downloaded public artifact.
//
// Each string below is quoted from a previously shipped artifact, so this file
// fails on the exact bytes that shipped rather than on a paraphrase of them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import * as deployPolicy from '../../pipeline/builder_deploy_policy.ts';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import { rglob, sortedPaths } from '../../pipeline/builder_bundle_files.ts';

const ROOT = packager.packagerConfig.ROOT;

// [finding, what it is, the exact text]. Case-insensitive: the leak is the
// wording, not its capitalisation.
const FORBIDDEN_TEXT: [string, string, string][] = [
  ['authoring-manual', 'decision-matrix editing manual', 'hand-editable'],
  ['authoring-guidance', 'stands-for lint guidance', 'candidate cart'],
  ['authoring-guidance', 'stands-for lint guidance', "twin's occurrences"],
  ['cad-provenance', 'Fusion document lineage', 'urn:adsk'],
  ['cad-provenance', 'measurement-run filenames', 'measurementArtifacts'],
  // The removed editor shell was one escaped string, so its markup survived as data.
  ['editor-dom', 'editor shell DOM', 'orientation editor bar'],
  ['editor-dom', 'editor shell DOM', 'decision-tree matrix mode'],
  ['editor-dom', 'editor shell DOM', 'preview-mode chrome'],
];

// An HTML comment inside a script is not a comment to a JavaScript parser.
const HTML_COMMENT_SUFFIXES = ['.js', '.mjs'];

function textLeaks(relative: string, text: string): string[] {
  const lowered = text.toLowerCase();
  const found = FORBIDDEN_TEXT.filter(([, , phrase]) => lowered.includes(phrase.toLowerCase()))
    .map(([finding, label, phrase]) => `${relative}: ${label} (${phrase}) - finding ${finding}`);
  if (HTML_COMMENT_SUFFIXES.some(suffix => relative.endsWith(suffix)) && text.includes('<!--')) {
    found.push(`${relative}: HTML comment in a script - finding editor-dom`);
  }
  return found;
}

function scanTree(root: string): string[] {
  const leaks: string[] = [];
  for (const item of sortedPaths(rglob(root))) {
    if (!fs.statSync(item).isFile() || !packager.TEXT_SUFFIXES.has(deployPolicy.pathSuffix(item).toLowerCase())) continue;
    leaks.push(...textLeaks(path.relative(root, item).split(path.sep).join('/'), fs.readFileSync(item, 'utf8')));
  }
  return leaks;
}

// The bundle's runtime half, compiled and staged exactly as packaged: the same
// transformation packageBundle applies, minus the project geometry.
let temporary = '';
let staged = '';
before(() => {
  packager.buildBrowserRuntime();
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'monolith-bundle-text-'));
  staged = path.join(temporary, 'runtime');
  for (const name of ['builder', 'core', 'assets']) packager.copyRuntimeTree(path.join(ROOT, name), staged, name);
});
after(() => {
  if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
});

test('the runtime tree carries no internal text', () => {
  assert.deepEqual(scanTree(staged), []);
});

test('the runtime tree carries no project list, which a site serves as data', () => {
  assert.ok(!fs.existsSync(path.join(staged, 'core/datasets.registry.json')));
});

test('the policy rejects a forbidden file in the output', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'monolith-forbidden-'));
  try {
    const out = path.join(directory, 'bundle');
    fs.mkdirSync(path.join(out, 'core'), { recursive: true });
    fs.writeFileSync(path.join(out, 'core', 'stands-for-lint.js'), "export const ADVICE='';\n");
    const violations: string[] = [];
    for (const item of sortedPaths(rglob(out))) {
      const relative = path.relative(out, item).split(path.sep).join('/');
      const reason = deployPolicy.forbiddenBundlePathReason(relative);
      if (reason) violations.push(`${reason}: ${relative}`);
    }
    assert.deepEqual(violations, ['forbidden bundle file: core/stands-for-lint.js']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('the stands-for lint is refused from a bundle by name', () => {
  assert.ok(deployPolicy.forbiddenBundlePathReason('core/stands-for-lint.js'));
});

test('the gate itself rejects each phrase', () => {
  for (const [finding, label, phrase] of FORBIDDEN_TEXT) {
    // The editor shell is excluded by path, not by wording.
    if (['orientation editor bar', 'decision-tree matrix mode', 'preview-mode chrome'].includes(phrase)) continue;
    assert.ok(deployPolicy.internalTextLeaks('core/example.js', phrase).length, `${label} / ${finding}`);
  }
});

test('a built bundle carries no internal text', t => {
  const configured = (process.env.MONOLITH_BUNDLE_DIR ?? '').trim();
  if (!configured) {
    t.skip('set MONOLITH_BUNDLE_DIR to scan a built bundle');
    return;
  }
  assert.ok(fs.statSync(path.join(configured, 'builder.html')).isFile(), `${configured} is not a Builder bundle`);
  assert.deepEqual(scanTree(configured), []);
});
