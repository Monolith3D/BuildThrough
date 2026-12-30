import { DATASETS } from './datasets.ts';
import { SETTINGS_STATE } from './state-settings.ts';
import { isLocalReview } from './deploy-flags.ts';

export const projectDefaultEnabled = (key: string) => Object.hasOwn(DATASETS, key);

export const isProjectShipped = (key: string) => SETTINGS_STATE.BUILDER_SETTINGS?.projectAvailability[key] ?? projectDefaultEnabled(key);

export const isProjectEnabled = (key: string) => isLocalReview() ? projectDefaultEnabled(key) : isProjectShipped(key);
