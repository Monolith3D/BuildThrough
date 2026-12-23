import type { BuilderSettingsDocument } from './builder-settings.js';
import type { LookDocument } from './appearance.js';
import { generation, type Lease } from './state-lease.js';
import { stateOwner } from './state.js';

interface SettingsFields {
  BUILDER_SETTINGS: BuilderSettingsDocument;
  MATERIAL_REFERENCE_DOC: LookDocument | null;
  cfgCamDir?: number[];
}

const owner = stateOwner<SettingsFields>();
export const SETTINGS_STATE: Readonly<SettingsFields> = owner.state;
export const setSettings = owner.set;

const settingsLoads = generation();
export function beginSettingsLoad(): Lease {
  return settingsLoads.begin();
}
