import { configuredSurfaceEnabled } from './phase-surface-policy.js';
import { SETTINGS_STATE } from './state-settings.js';
import { asRecord } from './doc-check.js';
import type { PairMatrix } from './pairs.js';
export let pairs: PairMatrix[] = [];
export const setPairs = (items: PairMatrix[]) => { pairs = items; };
export const PROJECT_SELECTOR_SURFACE = 'builder.project-selector';
export interface SelectorCrumb {
  label: string;
  fileLabel?: string;
  onClick?: () => void;
  href?: string
}
export interface BuildPart { label: string; project: string; guide: boolean; fields: string[] }
interface ProjectSelectorHooks {
  projectsAddress(): string;
  leaveForProjects(replace: boolean): void;
  crumbs(project: string, label: string): SelectorCrumb[];
  buildParts(project: string, config: Readonly<Record<string, unknown>>): BuildPart[] | null;
}

export const projectSelectorOn = (project: string, settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS): boolean =>
  !!project && configuredSurfaceEnabled(PROJECT_SELECTOR_SURFACE, project, asRecord(settings)?.['phaseSurfaces']);
export const projectSelectorOffered = (settings: unknown = SETTINGS_STATE.BUILDER_SETTINGS): boolean =>
  Object.keys(asRecord(asRecord(settings)?.['phaseSurfaces']) || {}).some(project => projectSelectorOn(project, settings));
let hooks: ProjectSelectorHooks | null = null;
export const installProjectSelectorHooks = (next: ProjectSelectorHooks | null): void => { hooks = next; };
export const projectSelectorHooks = (): ProjectSelectorHooks | null => hooks;
export const projectCrumbs = (project: string, label: string): SelectorCrumb[] => hooks ? hooks.crumbs(project, label) : [{ label }];
export const projectName = (project: string, label: string): string => projectCrumbs(project, label).at(-1)?.label || label;
export const projectFileLabel = (project: string, label: string): string => {
  const last = projectCrumbs(project, label).at(-1);
  return last?.fileLabel || last?.label || label;
};
export const selectorBuildParts = (project: string, config: Readonly<Record<string, unknown>>): BuildPart[] | null => hooks ? hooks.buildParts(project, config) : null;
