import { SETTINGS_STATE } from './state-settings.js';

export const STATUS_MAX = 24;
export type StatusPlace = 'project' | 'bom';

export function projectStatusLabel(project: string, place: StatusPlace = 'project'): string {
  const status = SETTINGS_STATE.BUILDER_SETTINGS?.projectPresentation?.[project]?.['status'];
  if (!status || typeof status !== 'object' || Array.isArray(status)) return '';
  const own = status as Record<string, unknown>;
  const text = place in own ? own[place] : own['project'];
  return typeof text === 'string' ? text.trim().slice(0, STATUS_MAX).trim() : '';
}
