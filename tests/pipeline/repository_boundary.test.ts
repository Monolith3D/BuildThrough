// Repository boundary gate: the generic working-text patterns, variants data
// fields, and the private term list an installation keeps outside the repository.
//
// Every fixture that a boundary pattern would match is assembled from pieces,
// so this file passes the scan it tests. The private term list is a synthetic
// one here: an installation's own list never appears in the repository.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import * as repository from '../../scripts/check_repository.ts';
import * as policy from '../../scripts/repository_rules.ts';
import type { BoundaryHit } from '../../scripts/repository_rules.ts';
import * as terms from '../../pipeline/private_terms.ts';
import { internalTextLeaks } from '../../pipeline/builder_deploy_policy.ts';

const j = (...pieces: string[]): string => pieces.join('');
const RUL = j('rul', 'ing');
const MAINT = j('maint', 'ainer');
const DATE = j('20', '26-09-03');

// A synthetic private term list: made-up folder, account and tool names.
const SYNTHETIC = terms.parsePrivateTerms(JSON.stringify({
  schema: terms.PRIVATE_TERMS_SCHEMA,
  text: [
    { reason: 'synthetic account', pattern: '(?<![\\p{L}\\p{N}_])zorblax(?![\\p{L}\\p{N}_])', flags: 'i' },
    { reason: 'synthetic tool', pattern: 'quux-tools' },
  ],
  paths: [
    { reason: 'synthetic inbox path', firstPart: 'inbox' },
    { reason: 'synthetic folder', part: 'secret_folder' },
    { reason: 'synthetic lease', nameStartsWith: 'lease-' },
    { reason: 'synthetic notes', partContains: 'notebook' },
    { reason: 'synthetic page', pathEquals: 'inbox.html' },
    { reason: 'synthetic fragment', pathContains: 'of-truth' },
  ],
}), 'synthetic.json');

/** No private term list (the tests below that need one pin the synthetic list). */
terms.pinPrivateTerms(terms.NO_PRIVATE_TERMS);
afterEach(() => terms.pinPrivateTerms(terms.NO_PRIVATE_TERMS));

function reasons(hits: readonly BoundaryHit[]): string[] {
  return hits.map(hit => hit.reason);
}

function contentReasons(text: string, relative = 'docs/notes.md'): string[] {
  return reasons(policy.boundaryContentHits(relative, text));
}

test('the synthetic private term list parses into its rules', () => {
  assert.deepEqual(SYNTHETIC.problems, []);
  assert.equal(SYNTHETIC.text.length, 2);
  assert.equal(SYNTHETIC.paths.length, 6);
});

test('without a private term list no path is denied by name', () => {
  for (const relative of ['inbox/app.ts', 'docs/secret_folder/a.md', 'core/lease-x.ts']) assert.deepEqual(policy.boundaryPathHits(relative), [], relative);
});

test('the private term list path rules catch their paths and nothing near them', () => {
  terms.pinPrivateTerms(SYNTHETIC);
  const positive: Record<string, string> = {
    'inbox/app.ts': 'synthetic inbox path',
    'Inbox/style.css': 'synthetic inbox path',
    'docs/secret_folder/a.md': 'synthetic folder',
    'docs/SECRET_FOLDER/b.md': 'synthetic folder',
    'core/lease-x.ts': 'synthetic lease',
    'docs/Lab-Notebook.md': 'synthetic notes',
    'inbox.html': 'synthetic page',
    'docs/book-of-truth/x.md': 'synthetic fragment',
  };
  for (const [relative, expected] of Object.entries(positive)) {
    assert.deepEqual(reasons(policy.boundaryPathHits(relative)), [expected], relative);
  }
  for (const relative of ['docs/inbox.md', 'core/my-lease-x.ts', 'docs/secret_folders.md', 'docs/note-book.md', 'builder/inbox.html']) {
    assert.deepEqual(policy.boundaryPathHits(relative), [], relative);
  }
});

test('the private term list text patterns are held by the gate and by the deploy policy', () => {
  terms.pinPrivateTerms(SYNTHETIC);
  assert.deepEqual(contentReasons('handed to Zorblax for review'), ['synthetic account']);
  assert.deepEqual(contentReasons('see quux-tools/knowledge'), ['synthetic tool']);
  assert.deepEqual(contentReasons('zorblaxian'), [], 'a word containing a bounded term is spared');
  assert.deepEqual(internalTextLeaks('variants/a.json', '{"by": "zorblax"}').map(([reason]) => reason), ['synthetic account ("zorblax")']);
  terms.pinPrivateTerms(terms.NO_PRIVATE_TERMS);
  assert.deepEqual(contentReasons('handed to Zorblax for review'), []);
  assert.deepEqual(internalTextLeaks('variants/a.json', '{"by": "zorblax"}'), []);
});

test('a configured private term list is read from the environment or the checkout git config, and an unusable one is a finding', () => {
  terms.pinPrivateTerms(null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-private-terms-'));
  const saved = process.env[terms.PRIVATE_TERMS_ENV];
  try {
    const file = path.join(dir, 'terms.json');
    fs.writeFileSync(file, JSON.stringify({ schema: terms.PRIVATE_TERMS_SCHEMA, text: [{ reason: 'synthetic tool', pattern: 'quux-tools' }], paths: [] }));
    process.env[terms.PRIVATE_TERMS_ENV] = file;
    assert.equal(terms.privateTermsFile(dir), file);
    assert.deepEqual(terms.loadPrivateTerms(dir).text.map(([reason]) => reason), ['synthetic tool']);
    delete process.env[terms.PRIVATE_TERMS_ENV];
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    const git = (...args: string[]): void => { assert.equal(spawnSync(repository.gitExecutable(), args, { cwd: repo, windowsHide: true }).status, 0, args.join(' ')); };
    git('init', '--quiet');
    assert.equal(terms.privateTermsFile(repo), null, 'nothing configured');
    git('config', terms.PRIVATE_TERMS_GIT_KEY, file);
    assert.equal(terms.privateTermsFile(repo), file);
    process.env[terms.PRIVATE_TERMS_ENV] = path.join(dir, 'missing.json');
    assert.match(terms.loadPrivateTerms(repo).problems.join('\n'), /cannot be read/, 'the environment wins, and a missing file is a problem');
    const bad = terms.parsePrivateTerms(JSON.stringify({ schema: 'other', text: [{ reason: 'x', pattern: '(' }, { pattern: 'y' }, { reason: ' ', pattern: 'z' }, { reason: 'f', pattern: 'z', flags: 42 }], paths: [{ reason: 'z' }, { part: 'x' }] }), 'bad.json');
    assert.equal(bad.problems.length, 7, bad.problems.join('\n'));
    const badJson = terms.parsePrivateTerms('{not json', 'corrupt.json');
    assert.match(badJson.problems[0] ?? '', /is not JSON/);
    const noArrays = terms.parsePrivateTerms(JSON.stringify({ schema: terms.PRIVATE_TERMS_SCHEMA, text: 'nope', paths: 'nope' }), 'empty.json');
    assert.deepEqual(noArrays.problems, []);
    assert.equal(SYNTHETIC.paths.find(([r]) => r === 'synthetic lease')?.[1]([]), false);
    terms.pinPrivateTerms(bad);
    const { problems } = repository.treeProblems(repo);
    assert.ok(problems.some(problem => problem.includes('private term list unusable')), problems.join('\n'));
  } finally {
    if (saved === undefined) delete process.env[terms.PRIVATE_TERMS_ENV];
    else process.env[terms.PRIVATE_TERMS_ENV] = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('each generic working-text pattern flags its wording and spares ordinary text', () => {
  const cases: Array<[string, string, string[]]> = [
    ['maintainer wording', j('per the ', MAINT, ' ', RUL, ' today'), [j('the ', MAINT, ' decided'), j(MAINT, ' notes')]],
    ['maintainer wording', j(MAINT, "s' decisions"), [j('re', MAINT, ' approval')]],
    ['maintainer wording', j('The ', MAINT, "'s approval"), []],
    ['maintainer wording', j('The ', MAINT, String.fromCharCode(0x2019), 's ', RUL), []],
    ['maintainer wording', j(MAINT, '  dictation'), []],
    ['dated attribution', j('the frame (', MAINT, ' ', DATE, ')'), [j('the ', MAINT, ' of the repository'), j('released ', DATE)]],
    ['dated attribution', j(MAINT, ', ', DATE, ': keep the seat'), []],
    ['dated attribution', j(MAINT, ': ', DATE), []],
    ['agent process wording', j('the ', 'agent', 'ic authoring analysis'), ['an agent edits', 'agency']],
    ['dated quote', j('// (', DATE, ': "keep the header still")'), [j('"', DATE, '", "next"'), j('source: ', DATE, " 'M5x10 fits'"), j('released ', DATE)]],
    ['dated quote', j('the ', DATE, ' "seat" note'), []],
    ['dated quote', j('His ', DATE, ' layout change'), [j('this ', DATE, ' build')]],
    ['quoted feedback', j('// the panel slides in (', '"the panel should come in from the left side")'), ['// e2c3098 ("fix(playback): replay incoming step bridges")', '// ("smart objects", first kind)', j('const s = (', '"the panel should come in from the left side");')]],
    ['quoted feedback', j('  * the lid (', '"we open the\n  * lid and then we lift the tray")'), []],
    ['person in a comment', j('// the label keeps h', 'is wording'), [j('// the reader gets the manual ', 'they came for'), j('const t = ', "'h", "is'"), j('// the ', 'helper and the theme')]],
    ['person in a comment', j('  * so s', 'he can see it'), []],
    ['quoted feedback', j('// the tray follows: ', '"it should rise as soon as the lid is open"'), [j('//   - the editor asks ', '"which revision is this image"'), j('// out of ', '"memory access out of\n// bounds"), a request that should fail as a whole')]],
    ['dated quote', j('H', 'is ', 'words: keep the tray low'), [j('// in other words, ', 'keep it')]],
    ['dated quote', j('// REWRITTEN ', DATE, '. The panel: ', '"left of it"'), [j('// Step chain (', DATE, '): the chain is one unit')]],
    ['dated lane', j('both from the ', DATE, ' la', 'ne'), [j('the ', DATE, ' plan'), 'the timeline lane']],
    ['dated lane', j('la', 'ne of ', DATE), []],
    ['private network endpoint', j('http://192', '.168.1.20/mcp'), ['version 1.168.2.3', 'http://8.8.8.8:80', 'http://192.169.1.1', 'a LAN host 192.168.1.20']],
    ['private network endpoint', j('host 10', '.0.0.7:8080'), ['v10.0.0.7:1', '110.0.0.7:80', '10.0.0.7.1:80']],
    ['private network endpoint', j('ws://172', '.20.3.4:9000'), ['172.15.3.4:80', 'ws://172.32.3.4']],
    ['session reference', j('the design ', 'sess', 'ion 1a2b3c4d'), [j('sess', 'ion 42'), j('sess', 'ion state abcdef12')]],
    ['session reference', j('Sess', 'ion id 1a2b3c4d-1a2b-3c4d'), []],
    ['lane identifier', j('built in la', 'ne-bundle'), ['.timeline-lane-label', 'lanes of the timeline']],
    ['lane identifier', j('the rev', 'iew lane'), []],
    [j(RUL, ' reference'), j('his ', RUL), ['rule it out', j('over', RUL)]],
  ];
  for (const [reason, positive, negatives] of cases) {
    assert.deepEqual(contentReasons(positive), [reason], positive);
    for (const negative of negatives) assert.deepEqual(contentReasons(negative), [], negative);
  }
});

test('a match inside an earlier pattern counts once, with its line and text', () => {
  const text = j('first\n\nper ', MAINT, ' ', RUL, '\n');
  const hits = policy.boundaryContentHits('core/x.ts', text);
  assert.equal(hits.length, 1);
  assert.deepEqual([hits[0]?.reason, hits[0]?.line, hits[0]?.match], ['maintainer wording', 3, j(MAINT, ' ', RUL)]);
});

test('variants data keys are flagged wherever they occur, with their lines', () => {
  const document = { steps: [{ id: 's1', stepWhy: '' }, { id: 's2', nested: { stepWhy: 'because' } }], receipt: {} };
  const text = JSON.stringify(document, null, 2);
  const hits = policy.boundaryDataHits('variants/projects/demo/steps.json', text);
  assert.deepEqual(reasons(hits), ['data key stepWhy', 'data key stepWhy', 'data key receipt']);
  const lines = text.split('\n');
  for (const hit of hits) assert.ok(lines[hit.line - 1]?.includes(hit.match), JSON.stringify(hit));
  for (const key of policy.BOUNDARY_DATA_KEYS) {
    assert.deepEqual(reasons(policy.boundaryDataHits('variants/a.json', JSON.stringify({ x: { [key]: 1 } }))), [`data key ${key}`]);
  }
  assert.deepEqual(policy.boundaryDataHits('core/steps.json', text), [], 'outside variants/');
  assert.deepEqual(policy.boundaryDataHits('variants/a.json', '{"note": "plain"}'), []);
  assert.deepEqual(policy.boundaryDataHits('variants/a.json', '{"stepWhy": '), [], 'unparseable JSON is left to other checks');
});

test('an internal workflow string counts only when it says something', () => {
  const doc = (value: unknown): string => JSON.stringify({ steps: [{ internalWorkflow: value }] });
  assert.deepEqual(reasons(policy.boundaryDataHits('variants/_sequence/demo.json', doc('reshoot after review'))),
    ['data internal workflow text']);
  for (const value of ['', '   ', null, 3]) {
    assert.deepEqual(policy.boundaryDataHits('variants/_sequence/demo.json', doc(value)), [], JSON.stringify(value));
  }
});

function gitRepo(prefix: string): { root: string; git: (...args: string[]) => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const executable = repository.gitExecutable();
  const git = (...args: string[]): void => {
    const result = spawnSync(executable, args, { cwd: root, windowsHide: true });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr.toString('utf8')}`);
  };
  git('init', '--quiet');
  return { root, git };
}

function write(root: string, relative: string, text: string): void {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, 'utf8');
}

const boundary = (problems: readonly string[]): string[] => problems.filter(problem => problem.startsWith('repository boundary: '));

test('the staged scan reads index blobs, and every path of the index', () => {
  terms.pinPrivateTerms(SYNTHETIC);
  const { root, git } = gitRepo('builder-boundary-staged-');
  try {
    write(root, 'docs/notes.md', j('per ', MAINT, ' ', RUL, '\n'));
    write(root, 'inbox/app.ts', 'export {};\n');
    git('add', 'docs/notes.md', 'inbox/app.ts');
    write(root, 'docs/notes.md', 'clean in the worktree only\n');
    assert.deepEqual(boundary(repository.stagedProblems(root).problems), [
      `repository boundary: maintainer wording in docs/notes.md:1: "${j(MAINT, ' ', RUL)}"`, 'repository boundary: synthetic inbox path: inbox/app.ts',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the worktree scan covers tracked and untracked files but not ignored ones', () => {
  terms.pinPrivateTerms(SYNTHETIC);
  const { root, git } = gitRepo('builder-boundary-tree-');
  try {
    write(root, '.gitignore', 'ignored/\n');
    write(root, 'core/tracked.ts', j('// handed to ', 'zorblax\n'));
    git('add', '.gitignore', 'core/tracked.ts');
    write(root, 'core/untracked.ts', j('// ', 'agent', 'ic notes\n'));
    write(root, 'ignored/notes.md', j('his ', RUL, '\n'));
    write(root, 'variants/_sequence/demo.json', JSON.stringify({ steps: [{ internalWorkflow: 'say more' }] }));
    assert.deepEqual(boundary(repository.treeProblems(root).problems), [
      `repository boundary: ${j('agent', ' process')} wording in core/untracked.ts:1: "${j('agent', 'ic')}"`,
      'repository boundary: data internal workflow text in variants/_sequence/demo.json:1: "say more"',
      'repository boundary: synthetic account in core/tracked.ts:1: "zorblax"',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
