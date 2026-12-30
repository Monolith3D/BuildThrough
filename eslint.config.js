// ESLint with typescript-eslint's strictTypeChecked rules, on type information
// from the TypeScript project that owns each file.
//
// Usage (repo root): npm run lint
// The file sits at the repo root so ESLint and editors find it without --config.
//
// Each block names the files a TypeScript project owns and lints them with that
// project's compiler options: the browser source with tsconfig.json (DOM lib),
// the Node scripts, pipeline and server with tsconfig.node.json, the tests and
// their support modules with tsconfig.tests.json. Every rule the preset turns on
// stays on unless a line below says why.
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

const ROOT = resolve(import.meta.dirname);
const BROWSER = [
  'assets/monolith-ui-primitives.ts',
  'builder/**/*.ts',
  'core/**/*.ts',
  'types/**/*.d.ts',
];
const NODE = [
  'bin/**/*.mjs',
  'scripts/**/*.ts',
  'pipeline/**/*.ts',
  'server/**/*.ts',
];
const TESTS = [
  '**/*.test.ts',
  '**/*.support.ts',
];
const project = (name) => ({ parserOptions: { project: `./${name}`, tsconfigRootDir: ROOT } });
const TEST_TSCONFIG = process.env['BUILDER_TEST_TSCONFIG'];
const testProject = TEST_TSCONFIG ? { parserOptions: { project: TEST_TSCONFIG, tsconfigRootDir: dirname(TEST_TSCONFIG) } } : project('tsconfig.tests.json');

// A test that reads a source file (.ts, .js, .css, .html, .py) asserts on its text, so it fails when the text
// changes and passes when the behaviour breaks. scripts/eslint-baseline.json holds the ones written before
// the rule, and the count only falls. The garden check (scripts/garden.ts) measures what a test catches.
const SOURCE_FILE = /\.(?:ts|js|mjs|cjs|css|html|py)$/;
function namesSource(node, scope, depth = 0) {
  if (!node || depth > 3) return false;
  switch (node.type) {
    case 'Literal': return typeof node.value === 'string' && SOURCE_FILE.test(node.value);
    case 'TemplateLiteral': return SOURCE_FILE.test(node.quasis.at(-1)?.value.cooked ?? '');
    case 'BinaryExpression': return namesSource(node.right, scope, depth);
    case 'TSAsExpression': case 'TSNonNullExpression': return namesSource(node.expression, scope, depth);
    case 'CallExpression': case 'NewExpression': return node.arguments.some(argument => namesSource(argument, scope, depth));
    case 'Identifier': {
      for (let at = scope; at; at = at.upper) {
        const definition = at.set.get(node.name)?.defs[0];
        if (definition) return definition.type === 'Variable' && definition.parent.kind === 'const' && namesSource(definition.node.init, at, depth + 1);
      }
      return false;
    }
    default: return false;
  }
}

// Which top-level area may import which (scripts/boundaries.json), for the code outside the tests. A test or test
// support file belongs to the tests wherever it sits. A root file such as serve.ts is an entry point: it may import any
// area, and no area may import it.
const BOUNDARIES = JSON.parse(readFileSync(resolve(ROOT, 'scripts/boundaries.json'), 'utf8'));
const LEGACY_PROJECT_MODULES = JSON.parse(readFileSync(resolve(ROOT, 'scripts/legacy_project_modules.json'), 'utf8'));
const LEGACY_MODULE_PATH_RE = /^(?:core|builder|pipeline|server|scripts)\/(?:.+\/)?(?:(?:.*[_-])?(?:gantry|printer|xy_belt|z_belt)|frame[-_](?:model|build|config|context|geometry|hardware|placement|scene)|legacy[-_]project[-_]plugin)/i;
const QUARANTINED_MODULES = new Set(LEGACY_PROJECT_MODULES.quarantined);
const QUARANTINED_IMPORTERS = Object.fromEntries(
  Object.entries(LEGACY_PROJECT_MODULES.importers).map(([file, targets]) => [file, new Set(targets)]),
);
const areaOf = file => /\.(test|support)\.[cm]?[jt]s$/.test(file) ? 'tests' : file.includes('/') ? file.split('/')[0] : 'the root';
const resolveLegacyTarget = rawTarget => {
  if (rawTarget.endsWith('.js')) return `${rawTarget.slice(0, -3)}.ts`;
  if (rawTarget.endsWith('.mjs')) return `${rawTarget.slice(0, -4)}.mts`;
  if (QUARANTINED_MODULES.has(`${rawTarget}.ts`)) return `${rawTarget}.ts`;
  if (QUARANTINED_MODULES.has(`${rawTarget}/index.ts`)) return `${rawTarget}/index.ts`;
  return rawTarget;
};
// The projects shared code must not name, from the term file named in BUILDER_PROJECT_NAMES (empty when unset), so
// the rule still knows them when a project's data lives outside the repository: a string that is an id or holds one as
// a path segment (variants/projects/<id>/, #<id>, <id>.json), or that holds a project's name, with a space or an
// underscore between its words. An id inside other words ('the gantry size') or a name in code is a word of the
// mechanism, not the project.
const PROJECT_NAMES_FILE = process.env['BUILDER_PROJECT_NAMES']?.trim();
const PROJECT_NAMES = PROJECT_NAMES_FILE
  ? JSON.parse(readFileSync(resolve(ROOT, PROJECT_NAMES_FILE), 'utf8'))
  : { ids: [], names: [], terms: [] };
const literally = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[ _-]/g, '[ _-]');
const joinTerm = (a, b) => a + b;
const BUILTIN_NEUTRAL_TERMS = [
  joinTerm('Vo', 'ron'), joinTerm('Tri', 'dent'), joinTerm('L', 'DO'), joinTerm('Mi', 'sumi'),
  joinTerm('HF', 'SB5'), joinTerm('HF', 'S5'), joinTerm('HF', 'S3'), joinTerm('HB', 'LTSB5'), joinTerm('HB', 'LTDB5'),
  joinTerm('Open', 'Builds'), joinTerm('Gates ', 'Belt'), joinTerm('MG', 'N9'), joinTerm('MG', 'N12'),
  joinTerm('EPX ', '86FR'), joinTerm('Carbon ', 'M2'), joinTerm('Chamber ', 'Heaters'),
  joinTerm('Monolith ', 'Gantry'), joinTerm('Monolith ', 'Zero'), joinTerm('Cloaked', 'Wayne'),
  joinTerm('Isolation ', 'Foot'), joinTerm('Vibration Isolation ', 'Feet'),
  joinTerm('Mesh ', 'Skirts'), joinTerm('Perforated Mesh ', 'Skirts'),
  joinTerm('Motorized Belt ', 'Tensioner'), joinTerm('v2-', 'base'), joinTerm('vt-', 'base'),
  joinTerm('Monolith ', 'Panels'), joinTerm('Monolith ', 'Frame'),
];
const LEGACY_EXTRUSION_RE = new RegExp(`(?<![A-Za-z])${joinTerm('HF', 'SB5')}(?![A-Za-z])`, 'gi');
const BUILTIN_TERM_PARTS = BUILTIN_NEUTRAL_TERMS.map(term => `(?<![A-Za-z])${literally(term)}(?![A-Za-z])`);
const BUILTIN_NEUTRAL = new RegExp(BUILTIN_TERM_PARTS.join('|'), 'i');
const ID_PART = PROJECT_NAMES.ids?.length ? `(?:^|[/#])(?:${PROJECT_NAMES.ids.map(literally).join('|')})(?:$|[/.])` : null;
const TERM_PARTS = [
  ...(PROJECT_NAMES.names ?? []).map(literally),
  ...(PROJECT_NAMES.terms ?? []).map(term => `(?<![A-Za-z])${literally(term)}(?![A-Za-z])`),
];
const PROJECT_PARTS = [...(ID_PART ? [ID_PART] : []), ...TERM_PARTS];
const PROJECT = PROJECT_PARTS.length ? new RegExp(PROJECT_PARTS.join('|'), 'i') : null;
const PROJECT_TERM = TERM_PARTS.length ? new RegExp(TERM_PARTS.join('|'), 'i') : null;
const identifierWords = name => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/[^A-Za-z]+/g, ' ').trim();
const isShorthandDuplicate = node => {
  const p = node.parent;
  if (!p) return false;
  if (p.type === 'Property' && p.shorthand && p.value === node) return true;
  if (p.type === 'ImportSpecifier' && p.local === node && p.imported.name === node.name) return true;
  if (p.type === 'ExportSpecifier' && p.exported === node && p.local.name === node.name) return true;
  return false;
};
// Where a project's file is, Node code asks server/project_files.ts: a string that spells the data folder (`variants`
// as a path part) anywhere else is a second answer. scripts/eslint-baseline.json holds the ones left, and the count only falls.
const DATA_PATH = /^variants$|(?:^|[^\w.-])variants\//;
const garden = {
  rules: {
    boundaries: {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          area: '{{from}} may not import {{to}} (scripts/boundaries.json).',
          quarantined: '{{from}} may not add an import of quarantined legacy project module {{to}} (scripts/legacy_project_modules.json).',
        },
      },
      create(context) {
        const file = relative(ROOT, context.filename).split('\\').join('/');
        const from = areaOf(file);
        const checkQuarantine = source => {
          if (source?.type !== 'Literal' || typeof source.value !== 'string' || !source.value.startsWith('.')) return;
          if (QUARANTINED_MODULES.has(file)) return;
          const rawTarget = relative(ROOT, resolve(dirname(context.filename), source.value)).split('\\').join('/');
          const target = resolveLegacyTarget(rawTarget);
          if ((QUARANTINED_MODULES.has(target) || LEGACY_MODULE_PATH_RE.test(target)) && !QUARANTINED_IMPORTERS[file]?.has(target)) {
            context.report({ node: source, messageId: 'quarantined', data: { from: file, to: target } });
          }
        };
        const check = source => {
          if (source?.type !== 'Literal' || typeof source.value !== 'string' || !source.value.startsWith('.')) return;
          const rawTarget = relative(ROOT, resolve(dirname(context.filename), source.value)).split('\\').join('/');
          const to = areaOf(rawTarget);
          if (from !== 'the root' && to !== from && !(BOUNDARIES[from] ?? []).includes(to)) {
            context.report({ node: source, messageId: 'area', data: { from, to } });
          }
          checkQuarantine(source);
        };
        return {
          ImportDeclaration: node => { check(node.source); },
          ExportAllDeclaration: node => { check(node.source); },
          ExportNamedDeclaration: node => { check(node.source); },
          ImportExpression: node => { check(node.source); },
          TSImportType: node => { checkQuarantine(node.argument?.type === 'TSLiteralType' ? node.argument.literal : node.source); },
        };
      },
    },
    'no-project-names': {
      meta: { type: 'problem', schema: [], messages: { project: 'Shared code names a project ({{name}}). Read it from the project\'s data instead.' } },
      create(context) {
        const rel = relative(ROOT, context.filename).split('\\').join('/');
        const allowLegacyExtrusionTest = /^tests\/server\/joins.*\.test\.ts$/.test(rel);
        const findMatch = (text, pattern) => {
          const candidate = allowLegacyExtrusionTest ? text.replace(LEGACY_EXTRUSION_RE, ' ') : text;
          return pattern?.exec(candidate)?.[0] ?? BUILTIN_NEUTRAL.exec(candidate)?.[0] ?? null;
        };
        const check = (node, text, pattern = PROJECT) => {
          const name = findMatch(text, pattern);
          if (name) context.report({ node, messageId: 'project', data: { name } });
        };
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              const name = findMatch(comment.value, PROJECT);
              if (name) context.report({ loc: comment.loc, messageId: 'project', data: { name } });
            }
          },
          Literal: node => { if (typeof node.value === 'string') check(node, node.value); },
          TemplateElement: node => { check(node, node.value.cooked ?? ''); },
          Identifier: node => { if (!isShorthandDuplicate(node)) check(node, identifierWords(node.name), PROJECT_TERM); },
        };
      },
    },
    'no-data-paths': {
      meta: { type: 'problem', schema: [], messages: { path: 'This spells a project data path. Ask server/project_files.ts where the file is.' } },
      create(context) {
        const check = (node, text) => { if (DATA_PATH.test(text)) context.report({ node, messageId: 'path' }); };
        return {
          Literal: node => { if (typeof node.value === 'string') check(node, node.value); },
          TemplateElement: node => { check(node, node.value.cooked ?? ''); },
        };
      },
    },
    'no-test-timers': {
      meta: { type: 'problem', schema: [], messages: { timer: 'A test may not wait on a timer ({{name}}). Wait for the event or the condition itself, yield a turn with setImmediate, and bound a test that can hang with the timeout option of test().' } },
      create(context) {
        const timer = name => /^(setTimeout|setInterval|waitForTimeout)$/.test(name);
        const replaced = node => node.parent.type === 'AssignmentExpression' && node.parent.left === node;
        const report = (node, name) => { context.report({ node, messageId: 'timer', data: { name } }); };
        const imported = node => { if (node.source.type === 'Literal' && /^(node:)?timers\/promises$/.test(String(node.source.value))) report(node, node.source.value); };
        return {
          Identifier(node) {
            const parent = node.parent;
            if (!timer(node.name) || ['TSTypeQuery', 'TSQualifiedName', 'MethodDefinition', 'PropertyDefinition'].includes(parent.type)) return;
            if (parent.type === 'Property' && (parent.parent.type !== 'ObjectPattern' || parent.key !== node)) return;
            if (parent.type === 'ImportSpecifier' && (parent.imported !== node || /^(node:)?timers\/promises$/.test(String(parent.parent.source.value)))) return;
            if (parent.type === 'MemberExpression' && parent.property === node && replaced(parent)) return;
            report(node, node.name);
          },
          Literal(node) {
            const parent = node.parent;
            if (typeof node.value !== 'string' || !timer(node.value)) return;
            if (parent.type === 'MemberExpression' ? parent.property === node && !replaced(parent) : parent.type === 'Property' && parent.key === node && parent.parent.type === 'ObjectPattern') report(node, node.value);
          },
          ImportDeclaration: imported,
          ImportExpression: imported,
        };
      },
    },
    'no-source-text': {
      meta: { type: 'problem', schema: [], messages: { source: 'This test reads a source file to assert on its text. Test the behaviour instead (scripts/garden.ts).' } },
      create(context) {
        return {
          CallExpression(node) {
            const callee = node.callee.type === 'MemberExpression' ? node.callee.property : node.callee;
            if (callee.type !== 'Identifier' || !['readFileSync', 'readFile'].includes(callee.name)) return;
            if (namesSource(node.arguments[0], context.sourceCode.getScope(node))) context.report({ node, messageId: 'source' });
          },
        };
      },
    },
  },
};

export default defineConfig(
  {
    ignores: [
      // Emitted by the browser project from its .ts sources.
      '**/*.js',
      '**/*.js.map',
      // Vendored third-party code.
      'assets/vendor/**',
    ],
  },
  {
    files: [...BROWSER, ...NODE, ...TESTS],
    extends: [tseslint.configs.strictTypeChecked],
    plugins: { garden },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // Numbers are interpolated into messages, keys and paths throughout the repo.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // String keys and labels are built with `'text' + number` throughout the repo.
      '@typescript-eslint/restrict-plus-operands': ['error', { allowNumberAndString: true }],
      // node:test awaits the promises its test, suite and hook calls return.
      '@typescript-eslint/no-floating-promises': ['error', {
        allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'it', 'describe', 'suite', 'before', 'after', 'beforeEach', 'afterEach'] }],
      }],
      // Arrow shorthand callbacks such as `list.forEach(x => use(x))` are the repo's callback style.
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
      // An underscore name marks a binding as unused on purpose, as TypeScript's noUnusedParameters reads it.
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_',
      }],
      // `{}` is `unknown` narrowed past null and undefined, which String() turns into text on purpose (Python's str() in the ports).
      '@typescript-eslint/no-base-to-string': ['error', { ignoredTypeNames: ['Error', 'RegExp', 'URL', 'URLSearchParams', '{}'] }],
      // Documents are plain JSON records keyed by id, and `delete record[id]` is how they drop a key (Python's del in the ports).
      '@typescript-eslint/no-dynamic-delete': 'off',
      // A `let` declared above the hoisted helpers that read it and assigned once further down would throw as a `const`, and a destructuring with one reassigned name stays one `let`.
      'prefer-const': ['error', { ignoreReadBeforeAssign: true, destructuring: 'all' }],
      // The code guards and coerces runtime data (JSON documents, DOM lookups, worker messages, indexed reads written for noUncheckedIndexedAccess) whose declared types are narrower than what can arrive, so dropping a guard is not provably behaviour-preserving.
      '@typescript-eslint/no-unnecessary-condition': 'off',
      // Same reason: String(), Number() and unary + normalise runtime values whose declared type already says string or number.
      '@typescript-eslint/no-unnecessary-type-conversion': 'off',
      // Same reason: `flag === true` and `flag === false` treat a non-boolean that arrives differently from `flag` and `!flag`.
      '@typescript-eslint/no-unnecessary-boolean-literal-compare': 'off',
      // `a && b()` and `c ? d() : e()` as statements are the ported code's conditional call style.
      '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
      // `[...text]` splits a string by code point on purpose, as Python's list(str) does.
      '@typescript-eslint/no-misused-spread': ['error', { allow: [{ from: 'lib', name: 'string' }] }],
    },
  },
  {
    files: ['builder/app-frame-loop.ts', 'builder/app-island.ts', 'builder/app-tracker.ts', 'builder/app-highlight.ts', 'builder/app-playback.ts'],
    rules: {
      // The Builder's module state that boot and the frame loop read before its line runs is a hoisted var on purpose (a `let` would throw).
      'no-var': 'off',
    },
  },
  {
    files: [...BROWSER, ...NODE],
    ignores: TESTS,
    rules: {
      'garden/boundaries': 'error',
      'garden/no-project-names': 'error',
    },
  },
  {
    files: NODE,
    ignores: [...TESTS, 'server/project_files.ts'],
    rules: {
      'garden/no-data-paths': 'error',
    },
  },
  {
    files: BROWSER,
    ignores: TESTS,
    languageOptions: project('tsconfig.json'),
  },
  {
    files: NODE,
    ignores: TESTS,
    languageOptions: project('tsconfig.node.json'),
  },
  {
    files: TESTS,
    languageOptions: testProject,
    rules: {
      'garden/no-project-names': 'error',
      'garden/no-source-text': 'error',
      'garden/no-test-timers': 'error',
      // Async test doubles stand in for fetch and loaders: a throw inside them must reject, not throw.
      '@typescript-eslint/require-await': 'off',
    },
  },
);
