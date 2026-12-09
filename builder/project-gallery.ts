import { PROJECTS, DS_LABELS, firstProjectKey } from '../core/projects.js';
import { isProjectEnabled } from '../core/project-availability.js';
import { selectorAdmits } from '../core/project-selector.js';
import { DATASETS } from '../core/datasets.js';
import { markPayloadAccepted, payloadPrompt } from '../core/project-payload.js';
import { formatBuilderHash, type BuilderRoute } from '../core/builder-route.js';
import type { confirmDialog } from '../core/chrome.js';

const PROJECT_GALLERY_LABELS={
  downloadTitle:(project: string)=>project,
  downloadMessage:(_project: string)=>'The 3D models download once and stay on this device.',
  downloadConfirm:'Open',
};

export function admittedProject(route:BuilderRoute):string {
  const project=route.project||(route.code?firstProjectKey():'');
  return project&&PROJECTS[project]&&isProjectEnabled(project)&&selectorAdmits(project) ? project : '';
}

export function needsProjectRuntime(route:BuilderRoute):boolean {
  if(!route.project) return !!route.code;
  return !!route.code || route.view!=='builder' || !PROJECTS[route.project];
}

export async function confirmGalleryProjectDownload(key:string, labels=PROJECT_GALLERY_LABELS,
  confirm:(typeof confirmDialog)=async options=>(await import('../core/chrome.js')).confirmDialog(options)):Promise<boolean> {
    const project=PROJECTS[key], dataset=project&&project.sets&&project.sets[0]||'';
    const record=dataset?DATASETS[dataset]:null;
    const base=record?String(record.base||''):'';
    if(!base) return true;
    let payload=null;
    try{ payload=await payloadPrompt({base, dataset}); }catch(_error){ payload=null; }
    if(!payload) return true;
    const projectName=String((project&&project.label)||(dataset&&DS_LABELS[dataset])||'This project');
    const answer=await confirm({
      title:labels.downloadTitle(projectName),
      message:labels.downloadMessage(projectName),
      confirmText:labels.downloadConfirm
    });
    if(answer!=='confirm') return false;
    markPayloadAccepted(dataset);
    return true;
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
