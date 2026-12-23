import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerPluginRoots } from './builder_contexts.ts';
import { loadPlugins, pluginsRoots, type SitePlugin } from './plugins.ts';
import { standardComponentsRoot } from './project_files.ts';

const BUILDER_ROOT = path.resolve(import.meta.dirname, '..');
const loaded = new Set<string>();

export interface NodePluginOptions {
  plugins?: readonly (string | SitePlugin)[];
  builderRoot?: string;
}

export async function ensureNodePluginsLoaded(options: NodePluginOptions = {}): Promise<SitePlugin[]> {
  const builderRoot = options.builderRoot ?? BUILDER_ROOT;
  const list = options.plugins
    ? options.plugins.map(item => (typeof item === 'string' ? loadPlugins([item])[0] : item)).filter((item): item is SitePlugin => !!item)
    : loadPlugins(pluginsRoots());
  if (list.length) registerPluginRoots(list.map(item => item.dir));
  for (const plugin of list) {
    if (!plugin.node) continue;
    const key = `${plugin.id}|${plugin.node.entry}`;
    if (loaded.has(key)) continue;
    const mod = await import(pathToFileURL(plugin.node.entry).href) as { register?: (host: { builderRoot: string; standardComponentsRoot: () => string | null; plugins: readonly SitePlugin[] }) => void | Promise<void> };
    if (typeof mod.register === 'function') await mod.register({ builderRoot, standardComponentsRoot, plugins: list });
    loaded.add(key);
  }
  return list;
}
