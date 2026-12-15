import { SETTINGS_STATE } from './state-settings.js';
import { projectSelectorHooks, projectSelectorOffered } from './project-selector.js';
import { projectsHomeLanes } from './builder-settings-document.js';

export function builderLane(hostname: string, mainAddress: string): 'dev' | 'main' {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  let live = '';
  try { live = new URL(mainAddress).hostname.toLowerCase(); } catch (_) {}
  return live && host && (host === live || host.endsWith('.' + live)) ? 'main' : 'dev';
}

const homeLane = (settings: unknown, hostname: string): string => {
  const addresses = projectsHomeLanes(settings);
  return addresses[builderLane(hostname, addresses.main)];
};

export function projectsHomeAddress(settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS, hostname: string = typeof location !== 'undefined' ? location.hostname : ''): string {
  return projectSelectorHooks()?.projectsAddress() ?? homeLane(settings, hostname);
}

export function safeProjectsHomeAddress(): string | undefined {
  try { return projectsHomeAddress() || undefined; } catch (_) { return undefined; }
}

export const projectsListedHere = (settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS, hostname: string = typeof location !== 'undefined' ? location.hostname : ''): boolean =>
  projectSelectorOffered(settings) || !homeLane(settings, hostname);

export function leaveForProjects({ replace = false }: { replace?: boolean } = {}): void {
  const selector = projectSelectorHooks();
  if (selector) {
    selector.leaveForProjects(replace);
    return;
  }
  const address = projectsHomeAddress();
  if (!address) throw new Error('No projects page is configured for this Builder (the home of its theme)');
  if (replace) location.replace(address); else location.assign(address);
}
