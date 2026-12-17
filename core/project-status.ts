import { SETTINGS_STATE } from './state-settings.js';

const STATUS_WORDS = { concept: 'Concept', unfinished: 'Unfinished' } as const;
export type StatusPlace = 'project' | 'bom';

export function projectStatusLabel(project: string, place: StatusPlace = 'project'): string {
  const status = SETTINGS_STATE.BUILDER_SETTINGS?.projectPresentation?.[project]?.['status'];
  if (!status || typeof status !== 'object' || Array.isArray(status)) return '';
  const own = status as Record<string, unknown>;
  const word = place in own ? own[place] : own['project'];
  return typeof word === 'string' && Object.hasOwn(STATUS_WORDS, word) ? STATUS_WORDS[word as keyof typeof STATUS_WORDS] : '';
}
