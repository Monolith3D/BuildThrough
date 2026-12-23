import { PROJECTS } from './projects.ts';
import { SETTINGS_STATE } from './state-settings.ts';
import { isLocalReview } from './deploy-flags.ts';

export const projectDefaultEnabled = (key: string) => Boolean(PROJECTS[key]?.sets?.length && PROJECTS[key]?.enabled !== false);

export const isProjectShipped = (key: string) => SETTINGS_STATE.BUILDER_SETTINGS?.projectAvailability[key] ?? projectDefaultEnabled(key);

export const isProjectEnabled = (key: string) => isLocalReview() ? projectDefaultEnabled(key) : isProjectShipped(key);
