import { DATASETS } from '../core/datasets.ts';
import { activePairs, evaluateSelection } from '../core/pairs.ts';
import { PROJECTS, firstProjectKey } from '../core/projects.ts';
import { isProjectEnabled } from '../core/project-availability.ts';
import { pairs } from '../core/project-selector.ts';
import { routeProjects, type BuilderRoute } from '../core/builder-route.ts';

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
