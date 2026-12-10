import { configuredSurfaceEnabled } from './phase-surface-policy.js';
import { SETTINGS_STATE } from './state-settings.js';
import { DATASETS } from './datasets.js';
import { PROJECTS } from './projects.js';

export const PROJECT_SELECTOR_SURFACE='builder.project-selector';

const record=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;

export function projectSelectorOn(project:string,settings:unknown=SETTINGS_STATE.BUILDER_SETTINGS):boolean {
  return !!project&&configuredSurfaceEnabled(PROJECT_SELECTOR_SURFACE,project,record(settings)?.['phaseSurfaces']);
}

export function projectSelectorOffered(settings:unknown=SETTINGS_STATE.BUILDER_SETTINGS):boolean {
  return Object.keys(record(record(settings)?.['phaseSurfaces'])||{}).some(project=>projectSelectorOn(project,settings));
}

export function platformProject(project:string):boolean {
  return !!DATASETS[PROJECTS[project]?.sets[0]||'']?.printer;
}

export function selectorAdmits(project:string,settings:unknown=SETTINGS_STATE.BUILDER_SETTINGS,platform:boolean=platformProject(project)):boolean {
  return !platform||projectSelectorOn(project,settings);
}

export interface SelectorCrumb { label:string;fileLabel?:string;onClick?:()=>void;href?:string }
export interface BuildChoice { id:string;label:string;value:string;options:{value:string;label:string}[];pick(value:string):void }
export interface BuildPart { label:string;fields:string[];guide:boolean;project?:string;pin?:Record<string,string|string[]>;context?:Record<string,string[]> }
interface ProjectSelectorHooks {
  projectsAddress():string;
  leaveForProjects(replace:boolean):void;
  crumbs(project:string,label:string):SelectorCrumb[];
  takeIncludes(project:string):Record<string,string>|null;
  takeSize?(project:string):Record<string,number>|null;
  buildChoice(project:string,config:Readonly<Record<string,unknown>>):BuildChoice|null;
  buildParts(project:string,config:Readonly<Record<string,unknown>>):BuildPart[]|null;
}

let hooks:ProjectSelectorHooks|null=null;
export function installProjectSelectorHooks(next:ProjectSelectorHooks|null):void { hooks=next; }
export function projectSelectorHooks():ProjectSelectorHooks|null { return hooks; }

export function projectCrumbs(project:string,label:string):SelectorCrumb[] {
  return hooks?hooks.crumbs(project,label):[{label}];
}

export function projectName(project:string,label:string):string {
  const crumbs=projectCrumbs(project,label);
  return crumbs[crumbs.length-1]?.label||label;
}

export function projectFileLabel(project:string,label:string):string {
  const last=projectCrumbs(project,label).at(-1);
  return last?.fileLabel||last?.label||label;
}

export function takeSelectorIncludes(project:string):Record<string,string>|null {
  return hooks?hooks.takeIncludes(project):null;
}

export function takeSelectorSize(project:string):Record<string,number>|null {
  return hooks?.takeSize?hooks.takeSize(project):null;
}

export function selectorBuildChoice(project:string,config:Readonly<Record<string,unknown>>):BuildChoice|null {
  return hooks?hooks.buildChoice(project,config):null;
}

export function selectorBuildParts(project:string,config:Readonly<Record<string,unknown>>):BuildPart[]|null {
  return hooks?hooks.buildParts(project,config):null;
}
