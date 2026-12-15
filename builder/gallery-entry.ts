import { THEME } from '../core/theme.js';
import { mountStaticBuilderPage } from './shell.js';
import { admittedProject, navigateToProject, needsProjectRuntime } from './project-gallery.js';
import { canRenderProjectLanding, landingHasChoices, loadProjectLanding, renderProjectLanding } from './project-landing.js';
import { builderRouteUrl, readBuilderRoute } from '../core/builder-route.js';
import { leaveForProjects } from '../core/projects-home.js';
import { installBuilderFreshnessGuard } from '../core/builder-source-freshness.js';

export async function bootGallery(): Promise<boolean> {
  const route = readBuilderRoute(location);
  if (!admittedProject(route)) {
    leaveForProjects({ replace: true });
    return true;
  }
  if (needsProjectRuntime(route) || !canRenderProjectLanding(route.project) || !await landingHasChoices(route.project)) return false;
  const loaded = await loadProjectLanding(route.project);
  if (!loaded.current() || JSON.stringify(readBuilderRoute(location)) !== JSON.stringify(route)) {
    location.reload();
    return true;
  }
  const open = (view: 'config' | 'about') => navigateToProject(route.project, view);
  const projects = () => leaveForProjects();
  const page = mountStaticBuilderPage({ bodyClasses: ['preconfig'], title: THEME.name, onKey: e => e.key === 'Escape' ? (projects(), true) : 'handled' });
  renderProjectLanding(route.project, () => open('config'), projects);
  const about = document.getElementById('aboutOpen');
  if (about) about.onclick = () => open('about');
  history.replaceState({ v: 'builder', d: 0 }, '', builderRouteUrl(route));
  const freshness = installBuilderFreshnessGuard();
  const canonicalRoute = JSON.stringify(readBuilderRoute(location));
  const routeChanged = () => {
    if (JSON.stringify(readBuilderRoute(location)) !== canonicalRoute) location.reload();
  };
  window.addEventListener('hashchange', routeChanged);
  window.addEventListener('popstate', routeChanged);
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    freshness.dispose();
    page.dispose();
    window.removeEventListener('hashchange', routeChanged);
    window.removeEventListener('popstate', routeChanged);
  });
  page.reveal();
  return true;
}
