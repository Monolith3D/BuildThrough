import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type * as TS from 'typescript';
import { errorText } from '../server/errors.ts';

export interface ClosureInput {
  root: string;
  entries: readonly string[];
  lazyEntries?: readonly string[];
  inlineScripts?: readonly { filename: string; text: string }[];
  staticProfiles?: Readonly<Record<string, readonly string[]>>;
  auditEntries?: readonly string[];
  externalImports?: readonly string[];
  computedImports?: Readonly<Record<string, readonly string[]>>;
  resourceScripts?: Readonly<Record<string, readonly string[]>>;
  importMap: Readonly<Record<string, string>>;
  modules?: ReadonlyMap<string, string>
  mounts?: Readonly<Record<string, string>>;
  withheldModules?: readonly string[];
}

export interface ClosureResult {
  files: string[];
  computedImports: { file: string; expression: string }[];
  staticProfiles: Record<string, { files: string[]; externalImports: string[] }>;
}

type StringLiteralLike = TS.StringLiteral | TS.NoSubstitutionTemplateLiteral;
let tsCache: typeof TS | null = null;
const loadTs = (): typeof TS => tsCache ??= createRequire(import.meta.url)('typescript') as typeof TS;

export function computeRuntimeClosure(input: ClosureInput): ClosureResult {
  const ts = loadTs();
  const root = fs.realpathSync(input.root);
  const modules = new Set<string>();
  const externalImports = new Set(input.externalImports ?? []);
  const computedImports = input.computedImports ?? {};
  const mounts = Object.entries(input.mounts ?? {});
  const withheldModules = new Set(input.withheldModules ?? []);
  const exceptions: { file: string; expression: string }[] = [];
  const staticEdges = new Map<string, Set<string>>(), staticExternals = new Map<string, Set<string>>();
  const addEdge = (g: Map<string, Set<string>>, from: string, to: string): void => {
    let e = g.get(from);
    if (!e) g.set(from, e = new Set());
    e.add(to);
  };

  const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

  const mountedFile = (value: string): string | null => {
    for (const [name, target] of mounts) {
      if (name.endsWith('/') ? value.startsWith(name) : value === name) {
        const sub = value.slice(name.length);
        if (name.endsWith('/') && (!sub || sub.split('/').some(part => !part || part === '.' || part === '..'))) {
          throw new Error(`invalid dependency: ${value}`);
        }
        const mounted = path.join(target, sub);
        if (fs.lstatSync(mounted).isSymbolicLink()) throw new Error(`symlink mounted dependency refused: ${value}`);
        const realMounted = fs.realpathSync(mounted);
        const realTarget = fs.realpathSync(target);
        if (name.endsWith('/') ? !inside(realMounted, realTarget) : realMounted !== realTarget) {
          throw new Error(`dependency escapes mount: ${value}`);
        }
        return realMounted;
      }
    }
    return null;
  };

  const localFile = (value: string): string => {
    const relVal = path.posix.normalize(value.replaceAll('\\', '/'));
    if (input.modules?.has(relVal)) return relVal
    if (input.modules && /^(?:(?:builder|core)\/.*|assets\/monolith-ui-primitives)\.js$/.test(relVal)) throw new Error(`missing compiled module: ${value}`)
    const mounted = mountedFile(relVal);
    if (mounted !== null) {
      if (!fs.statSync(mounted).isFile()) throw new Error(`invalid dependency: ${value}`);
      return relVal;
    }
    const abs = path.resolve(root, value), rel = path.relative(root, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`dependency escapes bundle: ${value}`);
    if (!fs.statSync(abs).isFile() || fs.realpathSync(abs) !== abs) throw new Error(`invalid dependency: ${value}`);
    return rel.replaceAll('\\', '/');
  };

  const mapped = (specifier: string): string | null => {
    const exact = input.importMap[specifier];
    if (exact !== undefined) return path.posix.normalize(exact);
    const prefix = Object.keys(input.importMap).filter(k => k.endsWith('/') && specifier.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    const base = prefix === undefined ? undefined : input.importMap[prefix];
    if (base === undefined || prefix === undefined) return null;
    const normalizedBase = path.posix.normalize(base);
    const resolved = path.posix.normalize(normalizedBase + specifier.slice(prefix.length));
    if (normalizedBase.endsWith('/') && !resolved.startsWith(normalizedBase)) throw new Error(`import ${specifier} escapes importmap prefix ${prefix}`);
    return resolved;
  };

  const dependency = (specifier: string, importer: string, eager = false): void => {
    if (externalImports.has(specifier)) {
      if (eager) addEdge(staticExternals, importer, specifier);
      return;
    }
    const target = specifier.startsWith('.') ? path.posix.join(path.posix.dirname(importer), specifier) : mapped(specifier) ?? '';
    if (!target) throw new Error(`unsupported bare import ${specifier} in ${importer}`);
    const normalized = path.posix.normalize(target.replaceAll('\\', '/'));
    if (withheldModules.has(normalized) && !fs.existsSync(path.resolve(root, normalized))) {
      if (eager) throw new Error(`static import of withheld surface module ${specifier} from ${importer}`);
      return;
    }
    let relative: string;
    try {
      relative = localFile(target);
    } catch (error) {
      throw new Error(`missing import ${specifier} from ${importer}: ${errorText(error)}`);
    }
    if (eager) addEdge(staticEdges, importer, relative);
    visit(relative);
  };

  const scan = (text: string, filename: string): void => {
    const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    if ((source as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length) throw new Error(`invalid JavaScript: ${filename}`);
    const literal = (n: TS.Node | undefined): n is StringLiteralLike => !!n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n));
    const moduleURL = (n: TS.Node): n is TS.NewExpression & { arguments: TS.NodeArray<TS.Expression> & [StringLiteralLike, ...TS.Expression[]] } =>
      ts.isNewExpression(n) && n.expression.getText(source) === 'URL' && literal(n.arguments?.[0]) && n.arguments?.[1]?.getText(source) === 'import.meta.url';
    const walk = (node: TS.Node): void => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) dependency((node.moduleSpecifier as TS.StringLiteral).text, filename, true);
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0];
        if (literal(arg)) dependency(arg.text, filename);
        else {
          const expression = arg?.getText(source);
          if (expression === undefined || !(computedImports[filename] ?? []).includes(expression)) throw new Error(`undeclared computed import ${expression ?? 'undefined'} in ${filename}`);
          exceptions.push({ file: filename, expression });
        }
      } else if (ts.isNewExpression(node)) {
        const made = node.expression.getText(source);
        if (['Worker', 'SharedWorker'].includes(made)) {
          const url = node.arguments?.[0];
          const expression = `new ${made}(${url?.getText(source) ?? ''})`;
          if (url && moduleURL(url)) dependency(url.arguments[0].text, filename);
          else if ((computedImports[filename] ?? []).includes(expression)) exceptions.push({ file: filename, expression });
          else throw new Error(`undeclared worker in ${filename}`);
        } else if (moduleURL(node) && /\.(?:m?js)$/.test(node.arguments[0].text)) dependency(node.arguments[0].text, filename);
      }
      ts.forEachChild(node, walk);
    };
    walk(source);
  };

  const visit = (relative: string): void => {
    if (modules.has(relative)) return;
    modules.add(relative);
    for (const resource of input.resourceScripts?.[relative] ?? []) visit(localFile(resource));
    if (/\.(?:m?js)$/.test(relative)) scan(input.modules?.get(relative) ?? fs.readFileSync(mountedFile(relative) ?? path.join(root, relative), 'utf8'), relative);
  };

  const staticProfile = (entries: readonly string[], reachable: Set<string>): { files: string[]; externalImports: string[] } => {
    const seen = new Set<string>(), external = new Set<string>();
    const follow = (relative: string): void => {
      if (seen.has(relative)) return;
      if (!reachable.has(relative)) throw new Error(`static profile entry is not in the runtime closure: ${relative}`);
      seen.add(relative);
      for (const t of staticEdges.get(relative) ?? []) follow(t);
      for (const t of staticExternals.get(relative) ?? []) external.add(t);
    };
    for (const entry of entries) follow(localFile(entry));
    for (const { filename } of input.inlineScripts ?? []) {
      for (const t of staticEdges.get(filename) ?? []) follow(t);
      for (const t of staticExternals.get(filename) ?? []) external.add(t);
    }
    return { files: [...seen].sort(), externalImports: [...external].sort() };
  };

  for (const entry of input.entries) visit(localFile(entry));
  for (const entry of input.lazyEntries ?? []) visit(localFile(entry));
  for (const entry of input.inlineScripts ?? []) scan(entry.text, entry.filename);
  const files = [...modules].sort(), usedExceptions = [...exceptions];
  const staticProfiles = Object.fromEntries(Object.entries(input.staticProfiles ?? {}).map(([name, entries]) => [name, staticProfile(entries, new Set(files))]));
  for (const entry of input.auditEntries ?? []) visit(localFile(entry));
  return { files, computedImports: usedExceptions, staticProfiles };
}
