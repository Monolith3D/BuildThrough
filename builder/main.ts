import { DATASETS } from '../core/datasets.ts';
import { installProjectLinks } from '../core/project-links.ts';
import { PROJECTS } from '../core/projects.ts';
import { builderRouteUrl, canonicalProjectAddress, readBuilderRoute, routeProjects } from '../core/builder-route.ts';
import { loadBuilderSettings } from '../core/builder-settings.ts';
import { leaveForProjects, projectsListedHere } from '../core/projects-home.ts';
import { DOWNLOADS_SURFACE } from '../core/download-page.ts';
import { configuredSurfaceEnabled } from '../core/phase-surface-policy.ts';
import { SETTINGS_STATE } from '../core/state-settings.ts';
import { admittedProject } from './project-gallery.ts';
import { showErrorBanner } from '../core/status-chrome.ts';

try {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;top:-9999px;left:-9999px;width:100px;height:100px;overflow-y:scroll;scrollbar-gutter:stable;scrollbar-width:thin';
  document.body.appendChild(probe);
  const gutter = Math.max(0, probe.offsetWidth - probe.clientWidth);
  probe.remove();
  document.documentElement.style.setProperty('--sb-gutter', gutter + 'px');
} catch (_) { document.documentElement.style.setProperty('--sb-gutter', '0px'); }

try {
  const datasets = Object.values(DATASETS);
  installProjectLinks(datasets);
  const settings = await loadBuilderSettings();
  if (settings?.pageLinks) installProjectLinks([...datasets, ...settings.pageLinks]);
  const redirect = () => {
    const address = canonicalProjectAddress(location);
    if (address) history.replaceState(history.state, '', address);
  };
  redirect();
  window.addEventListener('hashchange', redirect);
  window.addEventListener('popstate', redirect);
  let route = readBuilderRoute(location);
  if (routeProjects(route).some(id => !PROJECTS[id])) {
    const saved = await (await import('../core/project-plugins.ts')).savedRoute(route);
    if (saved) {
      route = {...route,...saved};
      history.replaceState(history.state,'',builderRouteUrl(route,{preserveBuilder:true}));
    }
  }
  const surfaces = (SETTINGS_STATE.BUILDER_SETTINGS as { phaseSurfaces?: unknown } | null)?.phaseSurfaces;
  if (route.project && configuredSurfaceEnabled(DOWNLOADS_SURFACE, route.project, surfaces)) {
    await (await import('./downloads-entry.ts')).bootDownloads(route.project);
  } else {
    const picker = projectsListedHere() ? await import('./project-picker.ts') : null;
    const items = picker ? await picker.installProjectPicker() : [];
    if (picker && !route.project) picker.renderProjectPicker(items);
    else if (!admittedProject(route)) leaveForProjects({ replace: true });
    else await import('./app.ts');
  }
} catch (error) {
  document.getElementById('loadOverlay')?.remove();
  document.body.classList.add('bootfailed');
  showErrorBanner(error instanceof Error ? error.message : String(error), { prefix: 'This build could not load: ', recover: { home: () => leaveForProjects() } });
  console.error(error);
}
