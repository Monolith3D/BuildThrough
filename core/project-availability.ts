import { projectRecords } from './project-links.js';
import { PROJECTS } from './projects.js';
import { SETTINGS_STATE } from './state-settings.js';
import { isLocalReview } from './deploy-flags.js';

const LSPROJECTS = 'monolith_builder_project_availability_v1';

export const projectDefaultEnabled = (key: string) => Boolean(PROJECTS[key]?.sets?.length && PROJECTS[key]?.enabled !== false);

function loadProjectAvailability(): Record<string, boolean> {
  const saved = SETTINGS_STATE.BUILDER_SETTINGS?.projectAvailability;
  if (saved && typeof saved === 'object') return saved;
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = JSON.parse(localStorage.getItem(LSPROJECTS) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? projectRecords(Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean')))
      : {};
  } catch (_) { return {}; }
}

export function isProjectShipped(key: string) {
  const saved = loadProjectAvailability();
  return Object.prototype.hasOwnProperty.call(saved, key) ? !!saved[key] : projectDefaultEnabled(key);
}

export const isProjectEnabled = (key: string) => isLocalReview() ? projectDefaultEnabled(key) : isProjectShipped(key);
