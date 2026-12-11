import { PROJECTS, firstProjectKey } from '../core/projects.js';
import { isProjectEnabled } from '../core/project-availability.js';
import { selectorAdmits } from '../core/project-selector.js';
import { formatBuilderHash, type BuilderRoute } from '../core/builder-route.js';

export function admittedProject(route:BuilderRoute):string {
  const project=route.project||(route.code?firstProjectKey():'');
  return project&&PROJECTS[project]&&isProjectEnabled(project)&&selectorAdmits(project) ? project : '';
}

export function needsProjectRuntime(route:BuilderRoute):boolean {
  if(!route.project) return !!route.code;
  return !!route.code || route.view!=='builder' || !PROJECTS[route.project];
}

export function navigateToProject(key:string,view:'builder'|'config'|'about'='builder'):void {
      const u=new URL(location.href);
      if(/(^|\/)builder\.html$/i.test(u.pathname)) u.searchParams.delete('builder');
      else u.searchParams.set('builder','1');
      ['project','c','build','view','stage','p'].forEach(k=>u.searchParams.delete(k));
      u.hash=formatBuilderHash({project:key,view});
      history.replaceState(null, '', u.toString());
      location.reload();
}
