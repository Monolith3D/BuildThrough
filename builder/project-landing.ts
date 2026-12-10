import { projectLease, setProject } from '../core/state-project.js';
import type { Lease } from '../core/state-lease.js';
import { at, must } from '../core/checked.js';
import { DATASETS } from '../core/datasets.js';
import { projectCrumbs } from '../core/project-selector.js';
import { PROJECTS } from '../core/projects.js';
import { loadBuilderProject } from '../core/builder-project.js';
import { copyText, loadBuilderCopy } from '../core/builder-copy.js';
import { fetchData } from '../core/data-transport.js';
import { isProjectEnabled } from '../core/project-availability.js';
import { guidedSetupEnabled } from '../core/deploy-flags.js';
import { isPhaseSurfaceOffered, phaseNarration, projectJourney, projectSurfacePhase } from '../core/phase-surfaces.js';
import { setCrumbs, setJourney, setPageIntro } from '../core/primitives.js';
import { projectsHomeAddress } from '../core/projects-home.js';

const projectsHomeAddressOrNone=():string|undefined=>{ try{ return projectsHomeAddress()||undefined; }catch(_){ return undefined; } };
import { CONFIGURE_START_NOTE, configureTile } from './configure-tile.js';

export function canRenderProjectLanding(project:string):boolean {
  const dataset=DATASETS[PROJECTS[project]?.sets[0]||''];
  return !!dataset?.matrix && isProjectEnabled(project) && !guidedSetupEnabled()
    && !isPhaseSurfaceOffered('builder.introduction',project);
}

export async function landingHasChoices(project:string):Promise<boolean> {
  const path=DATASETS[PROJECTS[project]?.sets[0]||'']?.matrix;
  if(!path) return false;
  try{
    const response=await fetchData(path);
    if(!response.ok) return true;
    const doc=await response.json() as {axes?:unknown;dimensions?:unknown}|null;
    if(!doc||typeof doc!=='object') return true;
    return (Array.isArray(doc.axes)&&doc.axes.length>0)||(Array.isArray(doc.dimensions)&&doc.dimensions.length>0);
  }catch(_){ return true; }
}

export async function loadProjectLanding(project:string):Promise<Lease> {
  setProject('projKey', project);
  const dsKey=at(must(PROJECTS[project],'project '+project).sets,0);
  setProject('dsKey', dsKey);
  setProject('DS', must(DATASETS[dsKey],'dataset '+dsKey));
  const loaded=projectLease();
  await Promise.all([loadBuilderProject(),loadBuilderCopy()]);
  return loaded;
}

export function renderProjectLanding(project:string,onConfigure:()=>void,onProjects:()=>void):void {
  const host=document.getElementById('buildTiles');
  if(!host) throw new Error('Project landing is missing');
  const phase=projectSurfacePhase('builder.configure')||projectSurfacePhase('builder.guide');
  const intro=copyText('builder.page.configure','intro','Start by configuring your build. Your choices generate the stages, the files and the BOM.');
  setPageIntro('buildHd',phase,phaseNarration(phase).intro||intro);
  setCrumbs('buildHd',[{label:'All projects',onClick:onProjects,href:projectsHomeAddressOrNone()},
    ...projectCrumbs(project,must(PROJECTS[project],'project '+project).label)]);
  setJourney(phase,projectJourney({surfaceIds:['builder.configure']}));
  const entry=document.createElement('div');
  entry.className='buildentry';
  const tile=configureTile({title:copyText('builder.tile.configure','title','Configure your build'),meta:copyText('builder.tile.configure','note',CONFIGURE_START_NOTE),action:'Configure',onOpen:onConfigure});
  tile.classList.add('entry-lead');
  entry.appendChild(tile);
  host.replaceChildren(entry);
}
