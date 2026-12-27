import { DATASETS } from '../core/datasets.js';
import { installProjectLinks } from '../core/project-links.js';
import { currentAddress, keepPlace, lastPlace, readBuilderRoute } from '../core/builder-route.js';
import { loadBuilderSettings } from '../core/builder-settings.js';
import { leaveForProjects, projectsListedHere } from '../core/projects-home.js';
import { DOWNLOADS_SURFACE } from '../core/download-page.js';
import { configuredSurfaceEnabled } from '../core/phase-surface-policy.js';
import { SETTINGS_STATE } from '../core/state-settings.js';
import { flagArrival, takeFlagArrival } from '../core/flags.js';
import { fetchSitePlugins, movedBuild } from '../core/project-plugins.js';
import { admittedProject } from './project-gallery.js';
import { showErrorBanner } from '../core/status-chrome.js';

try {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;top:-9999px;left:-9999px;width:100px;height:100px;overflow-y:scroll;scrollbar-gutter:stable;scrollbar-width:thin';
  document.body.appendChild(probe);
  const gutter = Math.max(0, probe.offsetWidth - probe.clientWidth);
  probe.remove();
  document.documentElement.style.setProperty('--sb-gutter', gutter + 'px');
} catch (_) { document.documentElement.style.setProperty('--sb-gutter', '0px'); }

try {
  takeFlagArrival();
  const datasets = Object.values(DATASETS).map(row => ({ ...row, project: row.id }));
  installProjectLinks(datasets);
  const asked = readBuilderRoute(location);
  const [settings] = await Promise.all([loadBuilderSettings(), (asked.project || asked.code) && fetchSitePlugins()]);
  if (settings?.pageLinks) installProjectLinks([...datasets, ...settings.pageLinks]);
  const redirect = () => {
    const address = currentAddress(location, movedBuild);
    if (address) history.replaceState(history.state, '', address);
  };
  redirect();
  const place = flagArrival() ? null : lastPlace();
  if (place) { history.replaceState(history.state, '', place); redirect(); }
  keepPlace();
  for (const moved of ['hashchange', 'popstate']) window.addEventListener(moved, () => { redirect(); keepPlace(); });
  const route = readBuilderRoute(location);
  const surfaces = (SETTINGS_STATE.BUILDER_SETTINGS as { phaseSurfaces?: unknown } | null)?.phaseSurfaces;
  const picker = projectsListedHere() ? await import('./project-picker.js') : null;
  const items = picker ? await picker.installProjectPicker() : [];
  if (route.project && configuredSurfaceEnabled(DOWNLOADS_SURFACE, route.project, surfaces)) await (await import('./downloads-entry.js')).bootDownloads(route.project);
  else if (picker && !route.project) picker.renderProjectPicker(items);
  else if (!admittedProject(route)) leaveForProjects({ replace: true });
  else await import('./app.js');
} catch (error) {
  document.getElementById('loadOverlay')?.remove();
  document.body.classList.add('bootfailed');
  showErrorBanner(error instanceof Error ? error.message : String(error), { prefix: 'This build could not load: ', recover: { home: () => leaveForProjects() } });
  console.error(error);
}
