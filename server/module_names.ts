import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ENGINE = pathToFileURL(path.resolve(import.meta.dirname, '..') + path.sep).href;
const NAMED: Readonly<Record<string, string>> = { '@builder/': ENGINE, 'buildthrough/core/': `${ENGINE}core/` };

function named(specifier: string): string | null {
  const prefix = Object.keys(NAMED).find(name => specifier.startsWith(name));
  if (prefix === undefined) return null;
  const rest = specifier.slice(prefix.length);
  if (rest.includes('\\') || rest.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`invalid core import: ${specifier}`);
  return `${NAMED[prefix] ?? ''}${rest}`;
}

function sourceOf(url: string): string | null {
  if (!url.startsWith('file:') || !url.endsWith('.js') || !url.startsWith(ENGINE) && fs.existsSync(new URL(url))) return null;
  const source = `${url.slice(0, -3)}.ts`;
  return fs.lstatSync(new URL(source), { throwIfNoEntry: false })?.isFile() ? source : null;
}

registerHooks({
  resolve(specifier, context, next) {
    const parent = context.parentURL ?? '', outside = parent.startsWith('file:') && !parent.startsWith(ENGINE);
    const own = named(specifier), address = own ?? (/^(?:\.\.?\/|file:)/.test(specifier) ? new URL(specifier, parent || undefined).href : '');
    const source = sourceOf(address);
    if (source !== null) return { url: source, shortCircuit: true };
    if (own !== null) return next(own, context);
    if (!outside || address || specifier.startsWith('node:')) return next(specifier, context);
    const engine = { ...context, parentURL: ENGINE };
    if (/^three(?:\/|$)/.test(specifier)) return next(specifier, engine);
    try { return next(specifier, context); } catch { return next(specifier, engine); }
  },
});
