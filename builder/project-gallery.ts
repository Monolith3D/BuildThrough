import { PROJECTS, firstProjectKey } from '../core/projects.js';
import { isProjectEnabled } from '../core/project-availability.js';
import { selectorAdmits } from '../core/project-selector.js';
import { builderRouteUrl, type BuilderRoute } from '../core/builder-route.js';

export function admittedProject(route: BuilderRoute): string {
  const project = route.project || (route.code ? firstProjectKey() : '');
  return project && PROJECTS[project] && isProjectEnabled(project) && selectorAdmits(project) ? project : '';
}

export function needsProjectRuntime(route: BuilderRoute): boolean {
  if (!route.project) return !!route.code;
  return !!route.code || route.view !== 'builder' || !PROJECTS[route.project];
}

export function navigateToProject(key: string, view: 'builder' | 'config' | 'about' = 'builder'): void {
  history.replaceState(null, '', builderRouteUrl({ project: key, view }));
  location.reload();
}
