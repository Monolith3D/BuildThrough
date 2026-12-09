// Repository boundary gate: the generic working-text patterns, variants data
// fields, the private term list an installation keeps outside the repository,
// the reviewed allowlist, and the baseline ratchet.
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
import * as policy from '../../scripts/check_repository.ts';
import type { BoundaryAllowEntry, BoundaryHit } from '../../scripts/check_repository.ts';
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

function contentHit(relative: string, reason: string, line = 1): BoundaryHit {
  return { path: relative, line, reason, match: 'x', kind: 'content' };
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
    const git = (...args: string[]): void => { assert.equal(spawnSync(policy.gitExecutable(), args, { cwd: repo, windowsHide: true }).status, 0, args.join(' ')); };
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
    const { verdict } = policy.boundaryTreeScan(repo);
    assert.equal(verdict.ok, false, 'an unusable list fails the scan');
    assert.ok(verdict.problems.some(problem => problem.includes('private term list unusable')), verdict.problems.join('\n'));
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

test('the boundary configuration files are not content-scanned', () => {
  const text = j('per ', MAINT, ' ', RUL);
  assert.deepEqual(policy.boundaryContentHits(policy.BOUNDARY_ALLOWLIST_PATH, text), []);
  assert.deepEqual(policy.boundaryContentHits(policy.BOUNDARY_BASELINE_PATH, text), []);
  assert.equal(policy.boundaryContentHits('scripts/other.json', text).length, 1);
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

test('a camera view ground reason counts only on a ground, with its line', () => {
  const doc = (reason: unknown): string => JSON.stringify({
    seq: { steps: [{ key: 's1', reason: 'not a ground', views: { 0: { r: [0, 0, 0, 1], ground: { face: 'LEFT', reason } } } }] },
  }, null, 2);
  const hits = policy.boundaryDataHits('variants/_sequence/demo.json', doc('lies on its side'));
  assert.deepEqual(reasons(hits), ['data ground reason text']);
  assert.equal(hits[0]?.match, 'lies on its side');
  const lines = doc('lies on its side').split('\n');
  assert.ok(lines[(hits[0]?.line ?? 0) - 1]?.includes('lies on its side'));
  for (const value of ['', '  ', null]) assert.deepEqual(policy.boundaryDataHits('variants/_sequence/demo.json', doc(value)), [], JSON.stringify(value));
});

test('an allowlist entry allows its exact span in matching files, and a stale one is reported', () => {
  const allowlist: BoundaryAllowEntry[] = [
    { reason: 'quoted on purpose', glob: 'docs/*.md', span: j('his ', RUL, ' stands') },
    { reason: 'matches nothing', glob: 'docs/*.md', span: 'absent text' },
  ];
  const text = j('As written, his ', RUL, ' stands. Then his ', RUL, ' changed.');
  const used = new Set<number>();
  const hits = policy.boundaryContentHits('docs/notes.md', text, allowlist, used);
  assert.equal(hits.length, 1, 'only the occurrence outside the span is left');
  assert.deepEqual([...used], [0]);
  const stale = policy.staleAllowlistHits(allowlist, used);
  assert.deepEqual(stale.map(hit => [hit.kind, hit.reason, hit.path]),
    [['config', 'stale boundary allowlist entry', policy.BOUNDARY_ALLOWLIST_PATH]]);
  assert.equal(policy.boundaryContentHits('core/notes.ts', text, allowlist).length, 2, 'the glob limits the entry');
  assert.ok(!policy.evaluateBoundary(stale, {}).ok, 'a stale entry fails the check');
});

test('allowlist and baseline files are validated', () => {
  assert.deepEqual(policy.parseBoundaryAllowlist(null), [[], []]);
  const [entries, problems] = policy.parseBoundaryAllowlist(JSON.stringify([
    { reason: 'r', glob: 'g', span: 's' }, { reason: '', glob: 'g', span: 's' }, 'loose',
  ]));
  assert.equal(entries.length, 1);
  assert.equal(problems.length, 2);
  assert.equal(policy.parseBoundaryAllowlist('{').at(1)?.length, 1);
  assert.deepEqual(policy.parseBoundaryBaseline(null), [null, []]);
  const [baseline, baselineProblems] = policy.parseBoundaryBaseline(JSON.stringify({ 'a.ts\tr': 2, 'no tab': 1, 'b.ts\tr': -1 }));
  assert.deepEqual(baseline, { 'a.ts\tr': 2 });
  assert.equal(baselineProblems.length, 2);
});

test('the baseline ratchet holds counts, fails growth and new pairs, and never covers a path hit', () => {
  const two = [contentHit('core/a.ts', 'dated lane', 1), contentHit('core/a.ts', 'dated lane', 9)];
  const key = 'core/a.ts\tdated lane';
  assert.deepEqual(policy.boundaryBaselineCounts(two), { [key]: 2 });

  const equal = policy.evaluateBoundary(two, { [key]: 2 });
  assert.deepEqual([equal.ok, equal.strict, equal.exceeded], [true, false, []]);
  assert.match(equal.summary ?? '', /2 hit\(s\) remain in 1 file/);

  const grown = policy.evaluateBoundary(two, { [key]: 1 });
  assert.equal(grown.ok, false);
  assert.deepEqual(grown.exceeded, [{ path: 'core/a.ts', reason: 'dated lane', count: 2, baseline: 1 }]);

  const shrunk = policy.evaluateBoundary(two, { [key]: 3 });
  assert.equal(shrunk.ok, true);
  assert.match(shrunk.summary ?? '', /1 pair\(s\) now below baseline/);

  const fresh = policy.evaluateBoundary([...two, contentHit('core/b.ts', 'dated lane')], { [key]: 2 });
  assert.equal(fresh.ok, false);
  assert.deepEqual(fresh.exceeded.map(row => row.path), ['core/b.ts']);

  terms.pinPrivateTerms(SYNTHETIC);
  const pathHit = policy.boundaryPathHits('inbox/app.ts');
  assert.deepEqual(policy.boundaryBaselineCounts(pathHit), {}, 'path hits are never written to the baseline');
  const denied = policy.evaluateBoundary(pathHit, { 'inbox/app.ts\tsynthetic inbox path': 5 });
  assert.equal(denied.ok, false);
  assert.ok(denied.problems.some(problem => problem.includes('synthetic inbox path: inbox/app.ts')));
});

test('without a baseline every hit fails', () => {
  const strict = policy.evaluateBoundary([contentHit('core/a.ts', 'dated lane')], null);
  assert.deepEqual([strict.ok, strict.strict, strict.summary], [false, true, null]);
  assert.equal(strict.exceeded.length, 1);
  const clean = policy.evaluateBoundary([], null);
  assert.deepEqual([clean.ok, clean.strict], [true, true]);
});

function gitRepo(prefix: string): { root: string; git: (...args: string[]) => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const executable = policy.gitExecutable();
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

test('the staged scan reads index blobs and the staged baseline', () => {
  terms.pinPrivateTerms(SYNTHETIC);
  const { root, git } = gitRepo('builder-boundary-staged-');
  try {
    write(root, 'docs/notes.md', j('per ', MAINT, ' ', RUL, '\n'));
    write(root, 'inbox/app.ts', 'export {};\n');
    git('add', 'docs/notes.md', 'inbox/app.ts');
    write(root, 'docs/notes.md', 'clean in the worktree only\n');

    const strict = policy.boundaryStagedScan(root).verdict;
    assert.equal(strict.strict, true);
    assert.deepEqual(strict.exceeded.map(row => [row.path, row.reason]), [['docs/notes.md', 'maintainer wording']]);
    assert.ok(strict.problems.some(problem => problem.includes('synthetic inbox path: inbox/app.ts')));

    write(root, policy.BOUNDARY_BASELINE_PATH, policy.boundaryBaselineText({ 'docs/notes.md\tmaintainer wording': 1 }));
    git('add', policy.BOUNDARY_BASELINE_PATH);
    const ratcheted = policy.boundaryStagedScan(root).verdict;
    assert.equal(ratcheted.strict, false);
    assert.deepEqual(ratcheted.exceeded, []);
    assert.equal(ratcheted.ok, false, 'the path hit still fails');

    const [problems, , verdict] = policy.stagedProblems(root);
    assert.ok(problems.some(problem => problem.includes('synthetic inbox path: inbox/app.ts')));
    assert.equal(verdict?.strict, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the worktree scan covers tracked and untracked files but not ignored ones, and --json prints the verdict', () => {
  terms.pinPrivateTerms(SYNTHETIC);
  const { root, git } = gitRepo('builder-boundary-tree-');
  try {
    write(root, '.gitignore', 'ignored/\n');
    write(root, 'core/tracked.ts', j('// handed to ', 'zorblax\n'));
    git('add', '.gitignore', 'core/tracked.ts');
    write(root, 'core/untracked.ts', j('// ', 'agent', 'ic notes\n'));
    write(root, 'ignored/notes.md', j('his ', RUL, '\n'));
    write(root, 'variants/_sequence/demo.json', JSON.stringify({ steps: [{ internalWorkflow: 'say more' }] }));

    const { verdict, counts } = policy.boundaryTreeScan(root);
    assert.deepEqual(counts, {
      'core/tracked.ts\tsynthetic account': 1,
      'core/untracked.ts\tagent process wording': 1,
      'variants/_sequence/demo.json\tdata internal workflow text': 1,
    });
    assert.equal(verdict.strict, true);

    write(root, policy.BOUNDARY_BASELINE_PATH, policy.boundaryBaselineText(counts));
    const lines: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]): void => { lines.push(args.map(String).join(' ')); };
    let code: number;
    try {
      code = policy.main(['--boundary', '--json'], root);
    } finally {
      console.log = log;
    }
    assert.equal(code, 0, lines.join('\n'));
    const printed = JSON.parse(lines.join('\n')) as { hits: unknown[]; strict: boolean; exceeded: unknown[]; ok: boolean };
    assert.deepEqual([printed.hits.length, printed.strict, printed.exceeded, printed.ok], [3, false, [], true]);
    assert.deepEqual(Object.keys(printed.hits[0] as object).sort(), ['line', 'match', 'path', 'reason']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
