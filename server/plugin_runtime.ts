import path from 'node:path';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import { CORE_IMPORT_PREFIX, loadPlugins, pluginsRoots, type SitePlugin } from './plugins.ts';
import { standardComponentsRoot } from './project_files.ts';

const BUILDER_ROOT = path.resolve(import.meta.dirname, '..');
const loaded = new Map<string, Promise<void>>()
const roots = new Set<string>()
const inPlugin = (url: string): boolean => [...roots].some(root => url.startsWith(root))

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(CORE_IMPORT_PREFIX)) {
      const sub = specifier.slice(CORE_IMPORT_PREFIX.length)
      if (!sub || sub.includes('\\') || sub.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`invalid core import: ${specifier}`)
      return next(new URL('../core/' + sub.replace(/\.js$/, '.ts'), import.meta.url).href, context)
    }
    if (context.parentURL && inPlugin(context.parentURL)) {
      if (specifier === 'three') return next(specifier, { ...context, parentURL: import.meta.url })
      if (specifier.startsWith('.') && specifier.endsWith('.js')) {
        const own = new URL(specifier, context.parentURL)
        const typed = new URL(own.href.slice(0, -3) + '.ts')
        if (!fs.existsSync(own) && inPlugin(typed.href) && fs.lstatSync(typed, { throwIfNoEntry: false })?.isFile()) return next(typed.href, context)
      }
    }
    return next(specifier, context)
  },
})

export interface NodePluginOptions {
  plugins?: readonly (string | SitePlugin)[];
  builderRoot?: string;
}

export async function ensureNodePluginsLoaded(options: NodePluginOptions = {}): Promise<SitePlugin[]> {
  const builderRoot = options.builderRoot ?? BUILDER_ROOT;
  const list = options.plugins
    ? options.plugins.map(item => (typeof item === 'string' ? loadPlugins([item])[0] : item)).filter((item): item is SitePlugin => !!item)
    : loadPlugins(pluginsRoots());
  for (const plugin of list) roots.add(pathToFileURL(path.resolve(plugin.dir) + path.sep).href)
  for (const plugin of list) {
    if (!plugin.node) continue;
    const entry = plugin.node.entry
    const key = `${plugin.id}|${entry}`
    let pending = loaded.get(key)
    if (!pending) {
      pending = (async () => {
        const mod = await import(pathToFileURL(entry).href) as { register?: (host: { builderRoot: string, standardComponentsRoot: () => string | null, plugins: readonly SitePlugin[] }) => void | Promise<void> }
        await mod.register?.({ builderRoot, standardComponentsRoot, plugins: list })
      })()
      loaded.set(key, pending)
      void pending.catch(() => loaded.delete(key))
    }
    await pending
  }
  return list;
}
