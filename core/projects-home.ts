import { SETTINGS_STATE } from './state-settings.ts';
import { projectSelectorHooks, projectSelectorOffered } from './project-selector.ts';
import { projectsHomeLanes } from './builder-settings-document.ts';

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

export function pickerReturnAddress(picker: string, publicOrigin: string, settings: unknown): string {
  const home = projectsHomeLanes(settings).main;
  if (!home || !picker || !publicOrigin) return picker;
  const from = new URL(picker), target = new URL(home);
  if (from.origin !== new URL(publicOrigin).origin || from.origin === target.origin) return picker;
  const pick = from.searchParams.get('pick');
  if (pick) target.searchParams.set('pick', pick);
  else target.searchParams.delete('pick');
  return target.href;
}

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
  visitProjectsPage(projectsHomeAddress(), replace);
}

export function visitProjectsPage(address: string, replace: boolean): void {
  if (!address) throw new Error('No projects page is configured for this Builder (the home of its theme)');
  if (replace) location.replace(address); else location.assign(address);
}
