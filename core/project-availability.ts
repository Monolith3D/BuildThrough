import { DATASETS } from './datasets.js';
import { SETTINGS_STATE } from './state-settings.js';
import { isLocalReview } from './deploy-flags.js';

export const projectDefaultEnabled = (key: string) => Object.hasOwn(DATASETS, key);

export const isProjectShipped = (key: string) => SETTINGS_STATE.BUILDER_SETTINGS?.projectAvailability[key] ?? projectDefaultEnabled(key);

export const isProjectEnabled = (key: string) => isLocalReview() ? projectDefaultEnabled(key) : isProjectShipped(key);
