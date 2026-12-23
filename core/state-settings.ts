import type { BuilderSettingsDocument } from './builder-settings.js';
import type { MaterialReferenceDocument } from './appearance.js';
import type { MaterialValues } from './materials.js';
import { generation, type Lease } from './state-lease.js';
import { stateOwner } from './state.js';

interface SettingsFields {
  BUILDER_SETTINGS: BuilderSettingsDocument;
  MATERIAL_REFERENCE_DOC: MaterialReferenceDocument | null;
  MATERIAL_REFERENCES: Record<string, Partial<MaterialValues>>;
  MATERIAL_LIBRARY_NAMES: Record<string, string>;
  cfgCamDir?: number[];
}

const owner = stateOwner<SettingsFields>();
export const SETTINGS_STATE: Readonly<SettingsFields> = owner.state;
export const setSettings = owner.set;

const settingsLoads = generation();
export function beginSettingsLoad(): Lease {
  return settingsLoads.begin();
}
