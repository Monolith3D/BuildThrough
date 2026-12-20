import { DATASETS } from '../core/datasets.js';
import { activePairs, evaluateSelection } from '../core/pairs.js';
import { PROJECTS, firstProjectKey } from '../core/projects.js';
import { isProjectEnabled } from '../core/project-availability.js';
import { pairs } from '../core/project-selector.js';
import { builderRouteUrl, routeProjects, type BuilderRoute } from '../core/builder-route.js';

export function admittedProject(route: BuilderRoute): string {
  const project = route.project || (route.code ? firstProjectKey() : '');
  const ids = routeProjects({project});
  if (!ids.length || !ids.every(id => PROJECTS[id] && isProjectEnabled(id))) return '';
  const reason = evaluateSelection(ids,pairs,id => PROJECTS[id]?.label || id);
  if (reason) throw new Error(reason);
  const guide = typeof location !== 'undefined' && new URLSearchParams(location.search).get('guide');
  if (guide && ids.includes(guide)) return guide;
  const moved = new Set(activePairs(ids,pairs).flatMap(p => p.align?.map(a => a.project) ?? []));
  return ids.sort().find(id => !moved.has(id) && !DATASETS[PROJECTS[id]?.sets[0] || '']?.generated)
    || ids.find(id => !moved.has(id)) || ids[0] || '';
}

export function needsProjectRuntime(route: BuilderRoute): boolean {
  if (!route.project) return !!route.code;
  return !!route.code || route.view !== 'builder' || !PROJECTS[route.project];
}

export function navigateToProject(key: string, view: 'builder' | 'config' | 'about' = 'builder'): void {
  history.replaceState(null, '', builderRouteUrl({ project: key, view }));
  location.reload();
}
