import { DATASETS, labelOf } from '../core/datasets.js';
import { activePairs, evaluateSelection } from '../core/pairs.js';
import { isProjectEnabled } from '../core/project-availability.js';
import { pairs } from '../core/project-selector.js';
import { routeProjects, type BuilderRoute } from '../core/builder-route.js';

export function admittedProject(route: BuilderRoute): string {
  const project = route.project || (route.code ? Object.keys(DATASETS)[0] ?? '' : '');
  const ids = routeProjects({project});
  if (!ids.length || !ids.every(id => DATASETS[id] && isProjectEnabled(id))) return '';
  const reason = evaluateSelection(ids,pairs,id => labelOf(id) || id);
  if (reason) throw new Error(reason);
  const guide = typeof location !== 'undefined' && new URLSearchParams(location.search).get('guide');
  if (guide && ids.includes(guide)) return guide;
  const moved = new Set(activePairs(ids,pairs).flatMap(p => p.align?.map(a => a.project) ?? []));
  return ids.sort().find(id => !moved.has(id) && !DATASETS[id]?.generated)
    || ids.find(id => !moved.has(id)) || ids[0] || '';
}
