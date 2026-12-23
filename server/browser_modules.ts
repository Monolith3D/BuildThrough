import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type * as TS from 'typescript';
import { isFile, slashRelative } from './files.ts';

interface BrowserProject { ts: typeof TS; options: TS.CompilerOptions; files: string[]; explain: (diagnostics: readonly TS.Diagnostic[]) => string }
const projects = new Map<string, BrowserProject>();
const translated = new Map<string, { version: string; code: string }>();

function browserProject(root: string): BrowserProject {
  const known = projects.get(root);
  if (known) return known;
  let ts: typeof TS;
  try { ts = createRequire(path.join(root, 'package.json'))('typescript') as typeof TS; } catch { throw new Error('TypeScript is not installed. Run pnpm install'); }
  const explain = (diagnostics: readonly TS.Diagnostic[]): string =>
    ts.formatDiagnostics(diagnostics, { getCanonicalFileName: name => name, getCurrentDirectory: () => root, getNewLine: () => '\n' }).trimEnd();
  const read = ts.readConfigFile(path.join(root, 'tsconfig.json'), name => ts.sys.readFile(name));
  const { options, fileNames, errors } = ts.parseJsonConfigFileContent(read.config, ts.sys, root);
  const problems = [...read.error ? [read.error] : [], ...errors];
  if (problems.length) throw new Error(explain(problems));
  const project = { ts, options, files: fileNames, explain };
  projects.set(root, project);
  return project;
}

export function browserSource(root: string, served: string): string | null {
  if (!/^(?:assets|builder|core)\/.+(?<!\.(?:d|support|test))\.js$/.test(served)) return null;
  const source = path.join(root, `${served.slice(0, -3)}.ts`);
  return isFile(source) ? source : null;
}

function namedAsJavaScript(ts: typeof TS, code: string): string {
  const ends: number[] = [];
  const visit = (node: TS.Node): void => {
    const name = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
    if (name && ts.isStringLiteralLike(name) && /^\.\.?\/.*\.ts$/.test(name.text)) ends.push(name.end - 1);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('module.js', code, ts.ScriptTarget.Latest));
  return ends.reduce((text, end) => `${text.slice(0, end - 3)}.js${text.slice(end)}`, code);
}

export function browserModule(root: string, source: string, inlineSourceMap = false): string {
  const { mtimeNs, size } = fs.statSync(source, { bigint: true }), version = `${String(mtimeNs)}:${String(size)}:${String(inlineSourceMap)}`;
  const known = translated.get(source);
  if (known?.version === version) return known.code;
  const { ts, options, explain } = browserProject(root);
  const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
    fileName: source, reportDiagnostics: true, compilerOptions: { ...options, sourceMap: false, inlineSourceMap, rewriteRelativeImportExtensions: false },
  });
  if (diagnostics?.length) throw new Error(explain(diagnostics));
  const code = namedAsJavaScript(ts, outputText);
  translated.set(source, { version, code });
  return code;
}

export function compileBrowser(root: string): Map<string, string> {
  const { ts, options, files, explain } = browserProject(root);
  const problems = ts.getPreEmitDiagnostics(ts.createProgram(files, options));
  if (problems.length) throw new Error(explain(problems));
  return new Map(files.filter(file => !file.endsWith('.d.ts')).map(file => [slashRelative(file, root).replace(/\.ts$/, '.js'), browserModule(root, file)]));
}
