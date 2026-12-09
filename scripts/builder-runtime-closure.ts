#!/usr/bin/env node
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';

interface ClosureInput {
  root: string;
  entries: string[];
  inlineScripts?: {filename: string; text: string}[];
  staticProfiles?: Record<string, string[]>;
  auditEntries?: string[];
  externalImports?: string[];
  computedImports?: Record<string, string[]>;
  resourceScripts?: Record<string, string[]>;
  importMap: Record<string, string>;
  mounts?: Record<string, string>;
  withheldModules?: string[];
}

const input = JSON.parse(fs.readFileSync(0, 'utf8')) as ClosureInput;
const root = fs.realpathSync(input.root);
const modules = new Set<string>();
const externalImports = new Set(input.externalImports || []);
const computedImports = input.computedImports || {};
const mounts = Object.entries(input.mounts || {});
const withheldModules = new Set(input.withheldModules || []);
const exceptions: {file: string; expression: string | undefined}[] = [];
const staticEdges = new Map<string, Set<string>>();
const staticExternals = new Map<string, Set<string>>();

function addEdge(graph: Map<string, Set<string>>, from: string, to: string): void {
  if (!graph.has(from)) graph.set(from, new Set());
  graph.get(from)?.add(to);
}

function mountedFile(value: string): string | null {
  for (const [name, target] of mounts) {
    if (name.endsWith('/') ? value.startsWith(name) : value === name) return path.join(target, value.slice(name.length));
  }
  return null;
}

function localFile(value: string): string {
  const relativeValue = path.posix.normalize(value.replaceAll('\\', '/'));
  const mounted = mountedFile(relativeValue);
  if (mounted !== null) {
    if (!fs.statSync(mounted).isFile()) throw new Error(`invalid dependency: ${value}`);
    return relativeValue;
  }
  const absolute = path.resolve(root, value);
  const relative = path.relative(root, absolute);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`dependency escapes bundle: ${value}`);
  if (!fs.statSync(absolute).isFile() || fs.realpathSync(absolute) !== absolute) throw new Error(`invalid dependency: ${value}`);
  return relative.replaceAll('\\', '/');
}

function errorMessage(error: unknown): string {
  return String((error as {message?: unknown} | null)?.message);
}

function mapped(specifier: string): string | null {
  const exact = input.importMap[specifier];
  if (exact !== undefined) return path.posix.normalize(exact);
  const prefix = Object.keys(input.importMap).filter(key => key.endsWith('/') && specifier.startsWith(key)).sort((a, b) => b.length - a.length)[0];
  return prefix === undefined ? null : path.posix.normalize(input.importMap[prefix] + specifier.slice(prefix.length));
}

function dependency(specifier: string, importer: string, eager = false): void {
  if (externalImports.has(specifier)) {
    if (eager) addEdge(staticExternals, importer, specifier);
    return;
  }
  let target: string;
  if (specifier.startsWith('.')) target = path.posix.join(path.posix.dirname(importer), specifier);
  else target = mapped(specifier) ?? '';
  if (!target) throw new Error(`unsupported bare import ${specifier} in ${importer}`);
  const normalized = path.posix.normalize(target.replaceAll('\\', '/'));
  if (withheldModules.has(normalized) && !fs.existsSync(path.resolve(root, normalized))) {
    if (eager) throw new Error(`static import of withheld surface module ${specifier} from ${importer}`);
    return;
  }
  let relative: string;
  try { relative = localFile(target); }
  catch (error) { throw new Error(`missing import ${specifier} from ${importer}: ${errorMessage(error)}`); }
  if (eager) addEdge(staticEdges, importer, relative);
  visit(relative);
}

type StringLiteralLike = ts.StringLiteral | ts.NoSubstitutionTemplateLiteral;

function scan(text: string, filename: string): void {
  const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if ((source as unknown as {parseDiagnostics: unknown[]}).parseDiagnostics.length) throw new Error(`invalid JavaScript: ${filename}`);
  const literal = (node: ts.Node | undefined): node is StringLiteralLike => !!node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));
  const moduleURL = (node: ts.Node): node is ts.NewExpression & {arguments: ts.NodeArray<ts.Expression> & [StringLiteralLike, ...ts.Expression[]]} =>
    ts.isNewExpression(node) && node.expression.getText(source) === 'URL'
    && literal(node.arguments?.[0]) && node.arguments?.[1]?.getText(source) === 'import.meta.url';
  const walk = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      dependency((node.moduleSpecifier as ts.StringLiteral).text, filename, true);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];
      if (literal(argument)) dependency(argument.text, filename);
      else {
        const expression = argument?.getText(source);
        if (expression === undefined || !(computedImports[filename] || []).includes(expression)) {
          throw new Error(`undeclared computed import ${expression} in ${filename}`);
        }
        exceptions.push({file: filename, expression});
      }
    } else if (ts.isNewExpression(node)) {
      if (['Worker', 'SharedWorker'].includes(node.expression.getText(source))) {
        const url = node.arguments?.[0];
        if (!url || !moduleURL(url)) throw new Error(`undeclared worker in ${filename}`);
        dependency(url.arguments[0].text, filename);
      } else if (moduleURL(node) && /\.(?:m?js)$/.test(node.arguments[0].text)) {
        dependency(node.arguments[0].text, filename);
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
}

function visit(relative: string): void {
  if (modules.has(relative)) return;
  modules.add(relative);
  for (const resource of input.resourceScripts?.[relative] || []) visit(localFile(resource));
  if (/\.(?:m?js)$/.test(relative)) scan(fs.readFileSync(mountedFile(relative) ?? path.join(root, relative), 'utf8'), relative);
}

function staticProfile(entries: string[], reachable: Set<string>): {files: string[]; externalImports: string[]} {
  const seen = new Set<string>(), external = new Set<string>();
  const follow = (relative: string): void => {
    if (seen.has(relative)) return;
    if (!reachable.has(relative)) throw new Error(`static profile entry is not in the runtime closure: ${relative}`);
    seen.add(relative);
    for (const target of staticEdges.get(relative) || []) follow(target);
    for (const target of staticExternals.get(relative) || []) external.add(target);
  };
  for (const entry of entries) follow(localFile(entry));
  for (const entry of input.inlineScripts || []) {
    for (const target of staticEdges.get(entry.filename) || []) follow(target);
    for (const target of staticExternals.get(entry.filename) || []) external.add(target);
  }
  return {files: [...seen].sort(), externalImports: [...external].sort()};
}

try {
  for (const entry of input.entries) visit(localFile(entry));
  for (const entry of input.inlineScripts || []) scan(entry.text, entry.filename);
  const files = [...modules].sort();
  const usedExceptions = [...exceptions];
  const staticProfiles = Object.fromEntries(Object.entries(input.staticProfiles || {}).map(
    ([name, entries]) => [name, staticProfile(entries, new Set(files))]));
  for (const entry of input.auditEntries || []) visit(localFile(entry));
  process.stdout.write(JSON.stringify({files, computedImports: usedExceptions, staticProfiles}));
} catch (error) {
  process.stderr.write(errorMessage(error) + '\n');
  process.exitCode = 1;
}
