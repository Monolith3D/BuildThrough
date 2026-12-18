// Repository privacy and local-residue policy checks.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as policy from '../../scripts/check_repository.ts';

test('unexpected control paths are rejected', () => {
  const cases: Record<string, string> = {
    '.workspace-local/cache.txt': 'local hidden control path present',
    'docs/.workspace/control.json': 'local hidden control path present',
    'docs/prompts/notes.md': 'local workflow path present',
    'docs/AGENTS.md': 'local workflow control file present',
    '.githooks/post-commit': 'local hidden control path present',
    'scratch.txt': 'unexpected root file',
    'notes.md': 'unexpected markdown file',
    'pipeline/_intake/source.step': 'raw intake file present',
    'server/failure.log': 'temporary or conflict file present',
    'docs/credentials.json': 'secret-control file present',
  };
  for (const [relative, expected] of Object.entries(cases)) {
    const findings = policy.relativePathFindings(relative);
    assert.ok(findings.some(item => item.includes(expected)), `${relative}: ${JSON.stringify(findings)}`);
  }
  assert.ok(policy.relativePathFindings('.githooks/post-commit').some(item => item.includes('local hidden control path present')));
});

test('the local notes file of a join graph is refused by name, the graph beside it is not', () => {
  assert.deepEqual(policy.relativePathFindings('variants/_joins/sample/graph.json'), []);
  for (const relative of ['variants/_joins/sample/graph.notes.json', 'variants/_joins/sample/Graph.Notes.json', 'docs/graph.notes.json']) {
    assert.ok(policy.relativePathFindings(relative).some(item => item.includes('local author notes file present')), relative);
  }
  assert.ok(policy.relativePathFindings('variants/_joins/sample/graph.json.combined.bak').some(item => item.includes('rollback copy present')));
});

test('a staged join notes file is refused', () => {
  const { root, git } = hygieneRepo('builder-repository-notes-');
  try {
    const notes = path.join(root, 'variants', '_joins', 'fixture', 'graph.notes.json');
    fs.mkdirSync(path.dirname(notes), { recursive: true });
    fs.writeFileSync(notes, JSON.stringify({ format: 'monolith-join-notes-v1', dataset: 'fixture', notes: { 'joins/a/intent/reason': [{ rev: 1, text: 'A synthetic note.' }] } }), 'utf8');
    git('add', '--force', 'variants/_joins/fixture/graph.notes.json');
    const [findings] = policy.stagedProblems(root);
    assert.ok(findings.some(item => item.includes('local author notes file present: variants/_joins/fixture/graph.notes.json')), JSON.stringify(findings));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the review rules file is allowed at the root and nowhere else', () => {
  assert.deepEqual(policy.relativePathFindings('AGENTS.md'), []);
  assert.deepEqual(policy.relativePathFindings('.github/pull_request_template.md'), []);
  const refused: Record<string, string> = {
    'docs/AGENTS.md': 'local workflow control file present',
    'scripts/AGENTS.md': 'local workflow control file present',
    '.github/AGENTS.md': 'local workflow control file present',
    'agents.md': 'local workflow control file present',
  };
  for (const [relative, expected] of Object.entries(refused)) {
    const findings = policy.relativePathFindings(relative);
    assert.ok(findings.some(item => item.includes(expected)), `${relative}: ${JSON.stringify(findings)}`);
  }
});

test('only README, AGENTS, LICENSE, and NOTICE are allowed at the root while policy docs live in .github/ or docs/', () => {
  for (const relative of ['README.md', 'AGENTS.md', 'LICENSE', 'NOTICE', '.github/CONTRIBUTING.md', 'docs/AUTHORING.md']) {
    assert.deepEqual(policy.relativePathFindings(relative), [], relative);
  }
  for (const extra of ['DISCLAIMER.md', 'SECURITY.md', 'CONTRIBUTING.md', 'SPEC.md', 'AUTHORING.md', 'builder.html', 'favicon.svg', 'serve.ts', 'run_js_tests.ts']) {
    assert.ok(policy.relativePathFindings(extra).some(item => item.includes('unexpected root')), extra);
  }
});

test('high-confidence secret shapes are rejected', () => {
  const samples: Record<string, string> = {
    'GitHub token': 'g' + 'hp_' + 'A'.repeat(40),
    'OpenAI API key': 'sk-' + 'A'.repeat(32),
    'AWS access key': 'AKIA' + 'A'.repeat(16),
    'private key block': '-'.repeat(5) + 'BEGIN RSA PRIVATE KEY' + '-'.repeat(5),
  };
  for (const [expected, text] of Object.entries(samples)) {
    assert.ok(policy.secretTextFindings(text).includes(expected), expected);
  }
  assert.deepEqual(policy.secretTextFindings('ordinary Builder-facing project text'), []);
});

test('Python word boundaries hold for non-ASCII letters', () => {
  // Python's \b treats an accented letter as a word character, so a token glued
  // to one is not a standalone token.
  assert.deepEqual(policy.secretTextFindings('é' + 'g' + 'hp_' + 'A'.repeat(40)), []);
  assert.deepEqual(policy.secretTextFindings('x sk-' + 'A'.repeat(29) + '-'), ['OpenAI API key']);
});

test('local workflow exports are rejected', () => {
  const samples: Record<string, string> = {
    'workspace activity export': '# Workspace ' + 'Active Work',
    'runtime instruction export': '<skills' + '_instructions>',
  };
  for (const [expected, text] of Object.entries(samples)) {
    assert.ok(policy.localWorkflowTextFindings(text).includes(expected), expected);
  }
  assert.deepEqual(policy.localWorkflowTextFindings('ordinary collaboration guidance'), []);
  // MULTILINE anchors see only \n, as Python's do.
  assert.deepEqual(policy.localWorkflowTextFindings('# Workspace ' + 'Active Work tail'), []);
  assert.deepEqual(policy.localWorkflowTextFindings('intro\n# workspace ' + 'ACTIVE work \r\nmore'), ['workspace activity export']);
});

test('critical repository policy rules are required', () => {
  const gitignore = [...policy.REQUIRED_GITIGNORE_LINES].sort().join('\n');
  assert.deepEqual(policy.repositoryPolicyFileFindings(gitignore, '* text=auto'), []);
  const findings = policy.repositoryPolicyFileFindings('*.tmp', '* text=auto');
  assert.ok(findings.some(item => item.includes('boundary rule')));
});

test('path suffixes follow Python', () => {
  assert.equal(policy.pathSuffix('foo.'), '.');
  assert.equal(policy.pathSuffix('..x'), '');
  assert.equal(policy.pathSuffix('.a.b'), '.b');
  assert.equal(policy.pathSuffix('.gitignore'), '');
  assert.equal(policy.pathStem('x.tar.gz'), 'x.tar');
});

test('staged scan reads the index, not the worktree', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-repository-policy-'));
  try {
    const git = policy.gitExecutable();
    spawnSync(git, ['init', '--quiet'], { cwd: root });
    const document = path.join(root, 'docs', 'collaboration.md');
    fs.mkdirSync(path.dirname(document), { recursive: true });
    fs.writeFileSync(document, '# Workspace ' + 'Active Work\n', 'utf8');
    assert.equal(spawnSync(git, ['add', 'docs/collaboration.md'], { cwd: root }).status, 0);
    fs.writeFileSync(document, '# Collaboration\n', 'utf8');

    const [findings, count] = policy.stagedProblems(root);
    assert.equal(count, 1);
    assert.ok(findings.some(item => item.includes('workspace activity export')), JSON.stringify(findings));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the private projects folder is skipped by the worktree scan, even as a link to storage elsewhere', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-repository-private-'));
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-repository-storage-'));
  try {
    fs.mkdirSync(path.join(storage, 'kept'));
    fs.writeFileSync(path.join(storage, 'kept', '.cache.json'), '{}', 'utf8');
    fs.mkdirSync(path.join(root, 'variants', 'projects', 'kept'), { recursive: true });
    fs.writeFileSync(path.join(root, 'variants', 'projects', 'kept', '.cache.json'), '{}', 'utf8');
    fs.symlinkSync(storage, path.join(root, 'variants', 'private'));
    const { problems } = policy.treeProblems(root);
    assert.ok(!problems.some(item => item.includes('variants/private/')), JSON.stringify(problems));
    assert.ok(problems.some(item => item.includes('variants/projects/kept/.cache.json')), 'the same file elsewhere in variants/ is reported');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(storage, { recursive: true, force: true });
  }
});

test('a local editor cache at the root is skipped by the worktree scan, never by the staged scan', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-repository-cache-'));
  try {
    fs.mkdirSync(path.join(root, '.impeccable'));
    fs.writeFileSync(path.join(root, '.impeccable', 'hook.cache.json'), '{}', 'utf8');
    fs.mkdirSync(path.join(root, 'docs', '.impeccable'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', '.impeccable', 'hook.cache.json'), '{}', 'utf8');
    const { problems } = policy.treeProblems(root);
    assert.ok(!problems.some(item => item.includes(': .impeccable')), JSON.stringify(problems));
    assert.ok(problems.some(item => item.includes('docs/.impeccable/hook.cache.json')), 'only the root cache is skipped');
    assert.ok(policy.relativePathFindings('.impeccable/hook.cache.json').some(item => item.includes('local hidden control path present')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function hygieneRepo(prefix: string): { root: string; git: (...args: string[]) => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const executable = policy.gitExecutable();
  const git = (...args: string[]): void => {
    const result = spawnSync(executable, args, { cwd: root, windowsHide: true });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr.toString('utf8')}`);
  };
  git('init', '--quiet');
  return { root, git };
}

// Not UTF-8 (a lone 0xFF), then a finding on its own line.
const NOT_UTF8 = Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.from('# Workspace ' + 'Active Work\n', 'utf8')]);

test('a text file that is not UTF-8 is still scanned, staged or in the tree', () => {
  assert.equal(policy.lenientText(Buffer.from([0x61, 0xff, 0x0d, 0x0a, 0x62])), 'a\ufffd\nb');
  const { root, git } = hygieneRepo('builder-repository-encoding-');
  try {
    const document = path.join(root, 'docs', 'collaboration.md');
    fs.mkdirSync(path.dirname(document), { recursive: true });
    fs.writeFileSync(document, NOT_UTF8);
    git('add', 'docs/collaboration.md');
    const [staged] = policy.stagedProblems(root);
    assert.ok(staged.some(item => item.includes('workspace activity export')), JSON.stringify(staged));
    const { problems } = policy.treeProblems(root);
    assert.ok(problems.some(item => item.includes('workspace activity export')), JSON.stringify(problems));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a text file too large to scan is reported, never passed', () => {
  const { root, git } = hygieneRepo('builder-repository-large-');
  try {
    const large = path.join(root, 'variants', '_sequence', 'large.json');
    fs.mkdirSync(path.dirname(large), { recursive: true });
    fs.writeFileSync(large, Buffer.alloc(policy.MAX_TEXT_SCAN + 1, 0x20));
    git('add', 'variants/_sequence/large.json');
    const [staged, , verdict] = policy.stagedProblems(root);
    assert.ok(staged.some(item => item.startsWith('staged text file not scanned: variants/_sequence/large.json')), JSON.stringify(staged));
    assert.equal(verdict?.ok, false, 'the boundary layer reports it too');
    assert.ok(verdict?.problems.some(item => item.includes('text file not scanned in variants/_sequence/large.json')), JSON.stringify(verdict?.problems));
    const { problems, boundary } = policy.treeProblems(root);
    assert.ok(problems.some(item => item.startsWith('text file not scanned: variants/_sequence/large.json')), JSON.stringify(problems));
    assert.equal(boundary.ok, false);
    assert.equal(policy.boundaryTreeScan(root).verdict.ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an accidental Git LFS pointer on a GLB fails the tree check', () => {
  const { root } = hygieneRepo('builder-repository-glb-pointer-');
  try {
    const pointer = 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 1234\n';
    const model = path.join(root, 'variants', 'projects', 'sample', 'shared.glb');
    fs.mkdirSync(path.dirname(model), { recursive: true });
    fs.writeFileSync(model, pointer);
    const pointers = policy.treeProblems(root).problems.filter(item => item.startsWith('Git LFS pointer instead of the file'));
    assert.deepEqual(pointers, ['Git LFS pointer instead of the file: variants/projects/sample/shared.glb']);
    fs.writeFileSync(model, 'glTF');
    assert.ok(!policy.treeProblems(root).problems.some(item => item.includes('shared.glb')), 'a model file passes');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('projectFiles, personal path check, boundary config shapes, pythonSyntaxErrors, registry errors, and CLI main', () => {
  assert.throws(() => policy.projectFiles([]), /must be an object/);
  assert.deepEqual(policy.projectFiles({ datasets: 'nope' }), []);
  assert.deepEqual(policy.projectFiles({ datasets: { bad: 1, demo: { manifest: 'variants/projects/demo/manifest.json', lib: '' } } }), ['variants/projects/demo/manifest.json']);

  const winUsers = ['C:', '\\', 'Users', '\\'].join('');
  assert.deepEqual(policy.textContentFindings('docs/a.md', winUsers + 'alice\\repo', 'bob'), ['personal absolute path in docs/a.md']);
  assert.deepEqual(policy.textContentFindings('docs/a.md', winUsers + 'example\\repo', 'bob'), []);
  assert.deepEqual(policy.textContentFindings('docs/a.md', winUsers + 'example\\repo', 'example'), ['personal absolute path in docs/a.md']);

  const [, allowHits] = policy.parseBoundaryAllowlist('{"not":"array"}');
  assert.ok(allowHits.some(h => h.reason === 'invalid boundary allowlist'));
  const [, baseHits] = policy.parseBoundaryBaseline('[1,2]');
  assert.ok(baseHits.some(h => h.reason === 'invalid boundary baseline'));

  const { root, git } = hygieneRepo('builder-repo-check-extra-');
  try {
    assert.deepEqual(policy.pythonSyntaxErrors([]), []);
    const okPy = path.join(root, 'scripts', 'ok.py');
    const badPy = path.join(root, 'scripts', 'bad.py');
    fs.mkdirSync(path.dirname(okPy), { recursive: true });
    fs.writeFileSync(okPy, 'x = 1\n');
    fs.writeFileSync(badPy, 'def broken(:\n');
    const [okErr, badErr] = policy.pythonSyntaxErrors([
      { path: okPy, filename: 'scripts/ok.py' },
      { path: badPy, filename: 'scripts/bad.py' },
    ]);
    assert.equal(okErr, null);
    assert.equal(typeof badErr, 'string');

    // treeProblems catches non-object registry JSON, invalid registry JSON, missing registry target, and Python syntax errors.
    const regFile = path.join(root, 'core', 'datasets.registry.json');
    fs.mkdirSync(path.dirname(regFile), { recursive: true });
    fs.writeFileSync(regFile, '[]');
    const nonObj = policy.treeProblems(root).problems;
    assert.ok(nonObj.some(p => p.includes('invalid dataset registry:')), JSON.stringify(nonObj));
    assert.ok(nonObj.some(p => p.includes('Python syntax error: scripts/bad.py')), JSON.stringify(nonObj));

    fs.writeFileSync(regFile, '{bad json');
    assert.ok(policy.treeProblems(root).problems.some(p => p.includes('invalid dataset registry:')));

    fs.writeFileSync(regFile, JSON.stringify({ schemaVersion: 3, datasets: { demo: { manifest: 'variants/projects/demo/manifest.json' } } }));
    assert.ok(policy.treeProblems(root).problems.some(p => p.includes('registry target missing: variants/projects/demo/manifest.json')));

    // Staged Python syntax error is reported cleanly.
    git('add', 'scripts/bad.py');
    const [stagedErrs] = policy.stagedProblems(root);
    assert.ok(stagedErrs.some(p => p.includes('staged Python syntax error: scripts/bad.py')), JSON.stringify(stagedErrs));

    // CLI main supports --boundary, --write-boundary-baseline, and --staged.
    const savedLog = console.log;
    const logs: string[] = [];
    console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
    try {
      assert.equal(policy.main(['--write-boundary-baseline'], root), 0);
      assert.equal(fs.existsSync(path.join(root, policy.BOUNDARY_BASELINE_PATH)), true);
      assert.equal(policy.main(['--boundary'], root), 0);
      assert.ok(logs.some(l => l.includes('REPOSITORY BOUNDARY CHECK PASS')));
      assert.equal(policy.main(['--staged'], root), 1);
    } finally {
      console.log = savedLog;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('markdown files are a closed set of six paths across the whole tree', () => {
  assert.equal(policy.ALLOWED_MARKDOWN_PATHS.size, 6);
  for (const allowed of ['README.md', 'AGENTS.md', '.github/CONTRIBUTING.md', '.github/pull_request_template.md', '.github/SECURITY.md', 'docs/AUTHORING.md']) {
    assert.deepEqual(policy.relativePathFindings(allowed), [], allowed);
  }
  for (const extra of ['notes.md', 'readme.md', 'docs/notes.md', 'docs/guide.mdx', 'scripts/README.md', 'core/spec.md', '.github/NOTES.md', 'themes/demo/README.md']) {
    const findings = policy.relativePathFindings(extra);
    const match = findings.find(item => item.includes('unexpected markdown file'));
    assert.ok(match, `${extra}: ${JSON.stringify(findings)}`);
    assert.ok(match.includes(extra), match);
    assert.ok(match.includes('rewrite one of these or leave it out'), match);
  }
  const { root, git } = hygieneRepo('builder-repository-md-closed-');
  try {
    const extra = path.join(root, 'docs', 'extra.md');
    fs.mkdirSync(path.dirname(extra), { recursive: true });
    fs.writeFileSync(extra, '# Extra\n', 'utf8');
    git('add', 'docs/extra.md');
    const [staged] = policy.stagedProblems(root);
    assert.ok(staged.some(item => item.includes('unexpected markdown file: docs/extra.md')), JSON.stringify(staged));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('project, vendor and printer names are flagged across tracked text while honest words and exempt paths pass', () => {
  const j = (...pieces: string[]): string => pieces.join('');
  const GANTRY = j('gant', 'ry');
  const PLAT_A = j('V', '2');
  const PLAT_B = j('V', 'T');
  const terms: policy.ProjectNameTerms = {
    ids: ['alpha-kit', GANTRY],
    names: ['Alpha Kit', 'Acme Frame'],
    terms: ['ZetaCorp', 'Helios'],
    caseSensitiveTerms: [PLAT_A, PLAT_B],
  };

  assert.equal(policy.parseProjectNames(null)[0], null);
  assert.ok(policy.parseProjectNames('{bad')[1].length > 0);
  assert.ok(policy.parseProjectNames('[]')[1].length > 0);
  assert.ok(policy.parseProjectNames(JSON.stringify({ ids: ['a'], names: [1], terms: [] }))[1].length > 0);
  const [parsed, parseErrors] = policy.parseProjectNames(JSON.stringify(terms));
  assert.deepEqual(parseErrors, []);
  assert.deepEqual(parsed, terms);

  const honest = [
    'const role = "printer-gantry";',
    'const axis = "gantry-y";',
    'const include = "with_gantry_tab";',
    'const gantrySize = 300;',
    '// Move the gantry of a printer along Y.',
    'import { x } from "./printer-gantry.js";',
    'import { y } from "./gantry-sizing.js";',
    'const allDone = true; const heliosource = 1;',
    'const v2 = [0, 1]; // OBJ vt 0.5 0.5 and format-v2 or schema_v2',
  ].join('\n');
  assert.deepEqual(policy.projectNameHits('core/motion.ts', honest, terms), []);

  const badText = [
    `const id = '${GANTRY}';`,
    `{"project": "${GANTRY}", "path": "/${GANTRY}/manifest.json"}`,
    `const desc = '${GANTRY}/z-belt-v1';`,
    'const path = "projects/alpha-kit/spec.json";',
    'const label = "Acme Frame"; // rec_zetacorp_path and helios-style',
    `const platforms = "${PLAT_A} and ${PLAT_B}";`,
  ].join('\n');
  const hits = policy.projectNameHits('tests/sample.test.ts', badText, terms);
  assert.deepEqual(
    hits.map(hit => [hit.line, hit.term]),
    [
      [1, `'${GANTRY}'`],
      [2, `"${GANTRY}"`],
      [2, GANTRY],
      [3, GANTRY],
      [4, 'alpha-kit'],
      [5, 'Acme Frame'],
      [5, 'zetacorp'],
      [5, 'helios'],
      [6, PLAT_A],
      [6, PLAT_B],
    ],
  );
  const findings = policy.projectNameFindings('tests/sample.test.ts', badText, terms);
  assert.equal(findings[0], `project, vendor or printer name in tests/sample.test.ts:1: '${GANTRY}'`);

  for (const exempt of [
    'pnpm-lock.yaml',
    'package-lock.json',
    'assets/vendor/lib.min.js',
    'assets/licences/GPL-3.0.txt',
  ]) {
    assert.equal(policy.isProjectNameExempt(exempt), true, exempt);
    assert.deepEqual(policy.projectNameFindings(exempt, badText, terms), [], exempt);
  }
  assert.equal(policy.isProjectNameExempt('core/motion.ts'), false);
  assert.equal(policy.isProjectNameExempt('themes/demo/theme.json'), false);

  const { root, git } = hygieneRepo('builder-repository-project-names-');
  const termsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-project-names-'));
  const saved = process.env[policy.PROJECT_NAMES_ENV];
  try {
    const write = (rel: string, body: string): void => {
      const target = path.join(root, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body, 'utf8');
    };
    const termsFile = path.join(termsDir, 'project-names.json');
    fs.writeFileSync(termsFile, JSON.stringify(terms), 'utf8');
    write('core/bad.json', '{"vendor": "ZetaCorp"}\n');
    git('add', 'core/bad.json');

    delete process.env[policy.PROJECT_NAMES_ENV];
    assert.ok(!policy.treeProblems(root).problems.some(item => item.includes('ZetaCorp')), 'empty word list when unset');

    process.env[policy.PROJECT_NAMES_ENV] = termsFile;
    const { problems: tree } = policy.treeProblems(root);
    assert.ok(tree.some(item => item === 'project, vendor or printer name in core/bad.json:1: ZetaCorp'), JSON.stringify(tree));

    const [staged] = policy.stagedProblems(root);
    assert.ok(staged.some(item => item === 'project, vendor or printer name in core/bad.json:1: ZetaCorp'), JSON.stringify(staged));
  } finally {
    if (saved === undefined) delete process.env[policy.PROJECT_NAMES_ENV];
    else process.env[policy.PROJECT_NAMES_ENV] = saved;
    fs.rmSync(termsDir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('checked documents may only name existing tracked paths, headings, scripts and pnpm commands', () => {
  for (const checked of [
    'README.md', 'AGENTS.md', '.github/CONTRIBUTING.md', '.github/pull_request_template.md',
    'docs/AUTHORING.md', 'NOTICE', '.github/ISSUE_TEMPLATE/bug.yml', '.github/ISSUE_TEMPLATE/config.yml',
  ]) {
    assert.equal(policy.isCheckedDocument(checked), true, checked);
  }
  for (const unchecked of ['core/a.ts', 'docs/other.md', '.github/workflows/checks.yml']) {
    assert.equal(policy.isCheckedDocument(unchecked), false, unchecked);
  }

  const anchors = policy.markdownHeadingAnchors([
    '<h1 align="center">BuildThrough</h1>',
    '## Run it',
    '```md',
    '## Ignored inside fence',
    '```',
    '## Setup',
    '## Setup',
  ].join('\n'));
  assert.deepEqual([...anchors].sort(), ['buildthrough', 'run-it', 'setup', 'setup-1']);

  const docs: Record<string, string> = {
    'README.md': [
      '<h1 align="center">BuildThrough</h1>',
      '<a href="docs/AUTHORING.md">Authoring</a>',
      'See [Authoring](docs/AUTHORING.md#the-loop), [Run it](#run-it), [Theme](themes/demo/) and [Web](https://example.com/x.md).',
      '## Run it',
      '```sh',
      '# comment mentioning pnpm nope and node scripts/fake.ts',
      'pnpm install --frozen-lockfile',
      'pnpm exec playwright install chromium',
      'pnpm build',
      'pnpm run lint',
      'node scripts/serve.ts --projects <project-folder>',
      '```',
      'Layout: `<project-folder>/project.json`, `<project-folder>/model/`, `<project-folder>/guide/`, `themes/demo/`, `scripts/serve.ts`.',
      'Refs: `origin/main`, `docs/*.md`, `https://example.com/a.json`, `--lower`, `4/3`, `.md`, `serve`, `write: false`.',
    ].join('\n'),
    'docs/AUTHORING.md': [
      '# Authoring',
      '## The loop',
      'See [README](../README.md#buildthrough).',
    ].join('\n'),
    'NOTICE': [
      'three.js 0.179.1',
      'Source: https://example.com/vendor/three',
      'Licence text: assets/licences/GPL-3.0.txt',
      'Bundle copy: <bundle>/vendor/three/',
    ].join('\n'),
  };
  const tracked = new Set(['README.md', 'docs/AUTHORING.md', 'NOTICE', 'LICENSE', 'scripts/serve.ts', 'themes/demo/theme.json', 'assets/licences/GPL-3.0.txt']);
  const scripts = new Set(['build', 'lint']);
  const read = (target: string): string | null => docs[target] ?? null;

  assert.deepEqual(policy.documentReferenceFindings('README.md', docs['README.md'] ?? '', tracked, scripts, read), []);
  assert.deepEqual(policy.documentReferenceFindings('docs/AUTHORING.md', docs['docs/AUTHORING.md'] ?? '', tracked, scripts, read), []);
  assert.deepEqual(policy.documentReferenceFindings('NOTICE', docs['NOTICE'] ?? '', tracked, scripts, read), []);

  const brokenMd = [
    '# Title',
    'Bad link [gone](docs/MISSING.md) and [dir-on-file](LICENSE/) and [escape](../../outside.md).',
    '<a href="docs/GONE.md">Gone</a>',
    'Bad anchors [self](#missing-heading) and [cross](docs/AUTHORING.md#missing-section).',
    'Missing paths `scripts/missing.ts`, `project.json`, `model/`, `guide/`.',
    'Bad inline commands `node scripts/nope.ts` and `pnpm nonexistent` and `pnpm run install`.',
    '```sh',
    'node scripts/absent.ts',
    'pnpm missing-script',
    '```',
  ].join('\n');
  assert.deepEqual(policy.documentReferenceFindings('README.md', brokenMd, tracked, scripts, read), [
    'missing document link target in README.md:2: docs/MISSING.md',
    'missing document link target in README.md:2: LICENSE/',
    'missing document link target in README.md:2: ../../outside.md',
    'missing document link target in README.md:3: docs/GONE.md',
    'missing document anchor in README.md:4: #missing-heading',
    'missing document anchor in README.md:4: docs/AUTHORING.md#missing-section',
    'missing repository path in README.md:5: scripts/missing.ts',
    'missing repository path in README.md:5: project.json',
    'missing repository path in README.md:5: model/',
    'missing repository path in README.md:5: guide/',
    'missing script in README.md:6: scripts/nope.ts',
    'missing package.json script in README.md:6: pnpm nonexistent',
    'missing package.json script in README.md:6: pnpm install',
    'missing script in README.md:8: scripts/absent.ts',
    'missing package.json script in README.md:9: pnpm missing-script',
  ]);

  const brokenNotice = 'See step-assembly/kernel.ts and assets/licences/GPL-3.0.txt.\n';
  assert.deepEqual(policy.documentReferenceFindings('NOTICE', brokenNotice, tracked, scripts, read), [
    'missing repository path in NOTICE:1: step-assembly/kernel.ts',
  ]);

  const { root, git } = hygieneRepo('builder-repository-doc-refs-');
  try {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { build: 'echo ok' } }), 'utf8');
    fs.writeFileSync(path.join(root, 'README.md'), 'Run `node scripts/missing.ts` and `pnpm bogus`.\n', 'utf8');
    git('add', 'package.json', 'README.md');
    const [staged] = policy.stagedProblems(root);
    assert.ok(staged.some(item => item === 'missing script in README.md:1: scripts/missing.ts'), JSON.stringify(staged));
    assert.ok(staged.some(item => item === 'missing package.json script in README.md:1: pnpm bogus'), JSON.stringify(staged));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('legacy project module quarantine rejects stale entries and new legacy-named modules', () => {
  const manifest = {
    quarantined: ['core/printer-config.ts', 'core/frame-model.ts'],
    importers: { 'core/config-resolve.ts': ['core/printer-config.ts'] },
  };
  const files: Record<string, string> = {
    [policy.LEGACY_MODULES_PATH]: JSON.stringify(manifest),
    'core/printer-config.ts': 'export const cfg = 1;\n',
    'core/frame-model.ts': 'export const m = 1;\n',
    'core/config-resolve.ts': "import { cfg } from './printer-config.js';\nexport const out = cfg;\n",
    'core/printer-extra.test.ts': 'export const ok = 1;\n',
  };
  const read = (target: string): string | null => files[target] ?? null;
  assert.deepEqual(policy.legacyProjectModuleFindings(new Set(Object.keys(files)), read), []);

  const badManifest = {
    quarantined: ['core/printer-config.ts', 'core/printer-config.ts', 'core/gone-frame.ts'],
    importers: {
      'core/printer-config.ts': ['core/printer-config.ts'],
      'core/missing-importer.ts': ['core/printer-config.ts'],
      'core/config-resolve.ts': ['core/printer-config.ts', 'core/printer-config.ts', 'core/unknown.ts'],
    },
  };
  const brokenFiles: Record<string, string> = {
    [policy.LEGACY_MODULES_PATH]: JSON.stringify(badManifest),
    'core/printer-config.ts': 'export const cfg = 1;\n',
    'core/config-resolve.ts': 'export const out = 1;\n',
    'core/printer-new.ts': 'export const bad = 1;\n',
    'core/gantry-helper.ts': 'export const bad = 2;\n',
    'core/frame-model-v2.ts': 'export const bad = 3;\n',
  };
  const findings = policy.legacyProjectModuleFindings(new Set(Object.keys(brokenFiles)), t => brokenFiles[t] ?? null);
  for (const expected of [
    'duplicate quarantined legacy module',
    'stale quarantined legacy module',
    'quarantined module listed as importer',
    'stale legacy importer',
    'duplicate legacy import edge',
    'unknown quarantined target',
    'stale legacy import edge',
    'unquarantined legacy project module: core/printer-new.ts',
    'unquarantined legacy project module: core/gantry-helper.ts',
    'unquarantined legacy project module: core/frame-model-v2.ts',
  ]) {
    assert.ok(findings.some(item => item.includes(expected)), `${expected}: ${JSON.stringify(findings)}`);
  }

  const j = (a: string, b: string): string => a + b;
  const { root, git } = hygieneRepo('builder-repository-builtin-terms-');
  try {
    const file = path.join(root, 'core', 'leak.test.ts');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `const a = '${j('Isolation ', 'Foot')}';\nconst b = '${j('Motorized Belt ', 'Tensioner')}';\n`, 'utf8');
    git('add', 'core/leak.test.ts');
    const [staged] = policy.stagedProblems(root);
    assert.ok(staged.some(item => item.includes(`core/leak.test.ts:1: ${j('Isolation ', 'Foot')}`)), JSON.stringify(staged));
    assert.ok(staged.some(item => item.includes(`core/leak.test.ts:2: ${j('Motorized Belt ', 'Tensioner')}`)), JSON.stringify(staged));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
