import type { BuilderSettingsDocument } from './builder-settings.ts';
import type { LookDocument } from './appearance.ts';
import { generation, type Lease } from './state-lease.ts';
import { stateOwner } from './state.ts';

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
