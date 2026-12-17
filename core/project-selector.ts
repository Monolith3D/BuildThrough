import { configuredSurfaceEnabled } from './phase-surface-policy.js';
import { SETTINGS_STATE } from './state-settings.js';
import { asRecord } from './doc-check.js';
import { DATASETS } from './datasets.js';
import { PROJECTS } from './projects.js';
import type { CompositionRulesDocument } from './composition.js';

export const PROJECT_SELECTOR_SURFACE = 'builder.project-selector';
export interface SelectorCrumb {
  label: string;
  fileLabel?: string;
  onClick?: () => void;
  href?: string
}
export interface BuildChoice {
  id: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  pick(value: string): void
}
export interface PinMap {
  from: string;
  map: Record<string, string[]>;
  whenExcluded?: string[]
}
export type PartPin = Record<string, string | string[] | PinMap>;
export interface BuildPart {
  label: string;
  fields: string[];
  guide: boolean;
  project?: string;
  pin?: PartPin;
  context?: Record<string, string[]>;
  rules?: CompositionRulesDocument
}
interface ProjectSelectorHooks {
  projectsAddress(): string;
  leaveForProjects(replace: boolean): void;
  crumbs(project: string, label: string): SelectorCrumb[];
  takeIncludes(project: string): Record<string, string> | null;
  takeSize?(project: string): Record<string, number> | null;
  buildChoice(project: string, config: Readonly<Record<string, unknown>>): BuildChoice | null;
  buildParts(project: string, config: Readonly<Record<string, unknown>>): BuildPart[] | null;
}

export const projectSelectorOn = (project: string, settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS): boolean =>
  !!project && configuredSurfaceEnabled(PROJECT_SELECTOR_SURFACE, project, asRecord(settings)?.['phaseSurfaces']);
export const projectSelectorOffered = (settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS): boolean =>
  Object.keys(asRecord(asRecord(settings)?.['phaseSurfaces']) || {}).some(project => projectSelectorOn(project, settings));
export const platformProject = (project: string): boolean => !!DATASETS[PROJECTS[project]?.sets[0] || '']?.printer;
export const selectorAdmits = (project: string, settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS, platform: boolean = platformProject(project)): boolean =>
  !platform || projectSelectorOn(project, settings);

let hooks: ProjectSelectorHooks | null = null;
export const installProjectSelectorHooks = (next: ProjectSelectorHooks | null): void => { hooks = next; };
export const projectSelectorHooks = (): ProjectSelectorHooks | null => hooks;
export const projectCrumbs = (project: string, label: string): SelectorCrumb[] => hooks ? hooks.crumbs(project, label) : [{ label }];
export const projectName = (project: string, label: string): string => projectCrumbs(project, label).at(-1)?.label || label;
export const projectFileLabel = (project: string, label: string): string => {
  const last = projectCrumbs(project, label).at(-1);
  return last?.fileLabel || last?.label || label;
};
export const takeSelectorIncludes = (project: string): Record<string, string> | null => hooks ? hooks.takeIncludes(project) : null;
export const takeSelectorSize = (project: string): Record<string, number> | null => hooks?.takeSize ? hooks.takeSize(project) : null;
export const selectorBuildChoice = (project: string, config: Readonly<Record<string, unknown>>): BuildChoice | null => hooks ? hooks.buildChoice(project, config) : null;
export const selectorBuildParts = (project: string, config: Readonly<Record<string, unknown>>): BuildPart[] | null => hooks ? hooks.buildParts(project, config) : null;
