import { DATASETS, labelOf } from '../core/datasets.ts';
import { activePairs, evaluateSelection } from '../core/pairs.ts';
import { isProjectEnabled } from '../core/project-availability.ts';
import { pairs } from '../core/project-selector.ts';
import { guideProject, routeProjects, type BuilderRoute } from '../core/builder-route.ts';

export function admittedProject(route: BuilderRoute): string {
  const project = route.project || (route.code ? Object.keys(DATASETS)[0] ?? '' : '');
  const ids = routeProjects({project});
  if (!ids.length || !ids.every(id => DATASETS[id] && isProjectEnabled(id))) return '';
  const reason = evaluateSelection(ids,pairs,id => labelOf(id) || id);
  if (reason) throw new Error(reason);
  const guide = typeof location !== 'undefined' && guideProject();
  if (guide && ids.includes(guide)) return guide;
  const moved = new Set(activePairs(ids,pairs).flatMap(p => p.align?.map(a => a.project) ?? []));
  return ids.sort().find(id => !moved.has(id) && !DATASETS[id]?.generated)
    || ids.find(id => !moved.has(id)) || ids[0] || '';
}
