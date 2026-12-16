import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerPluginRoots } from './builder_contexts.ts';
import { loadPlugins, pluginsRoots, type SitePlugin } from './plugins.ts';
import { standardComponentsRoot } from './project_files.ts';

const BUILDER_ROOT = path.resolve(import.meta.dirname, '..');
const loadedByGraph = new Set<string>();
const legacyLoadedByGraph = new Set<string>();

export interface NodePluginOptions {
  plugins?: readonly (string | SitePlugin)[];
  builderRoot?: string;
  graphTag?: string;
}

export const legacyPluginsEnabled = (): boolean => process.env['BUILDER_DISABLE_LEGACY_PLUGINS'] !== '1';

export async function ensureNodePluginsLoaded(options: NodePluginOptions = {}): Promise<SitePlugin[]> {
  const builderRoot = options.builderRoot ?? BUILDER_ROOT;
  const tag = options.graphTag ?? '';
  const list = options.plugins
    ? options.plugins.map(item => (typeof item === 'string' ? loadPlugins([item])[0] : item)).filter((item): item is SitePlugin => !!item)
    : loadPlugins(pluginsRoots());
  if (list.length) registerPluginRoots(list.map(item => item.dir));
  for (const plugin of list) {
    if (!plugin.node) continue;
    const key = `${tag}|${plugin.id}|${plugin.node.entry}`;
    if (loadedByGraph.has(key)) continue;
    const baseUrl = pathToFileURL(plugin.node.entry).href;
    const url = tag ? `${baseUrl}?builderctx=${tag}` : baseUrl;
    const mod = await import(url) as { register?: (host: { builderRoot: string; standardComponentsRoot: () => string | null; plugins: readonly SitePlugin[] }) => void | Promise<void> };
    if (typeof mod.register === 'function') await mod.register({ builderRoot, standardComponentsRoot, plugins: list });
    loadedByGraph.add(key);
  }
  if (legacyPluginsEnabled() && !legacyLoadedByGraph.has(tag)) {
    const legacy = await import('./legacy_project_plugin.ts');
    await legacy.registerLegacyNodePlugin({ builderRoot, graphTag: tag });
    legacyLoadedByGraph.add(tag);
  }
  return list;
}
