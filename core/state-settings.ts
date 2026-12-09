import type { BuilderSettingsDocument, SettingsLoadStatus } from './builder-settings.js';
import type { MaterialReferenceDocument } from './appearance.js';
import type { MaterialValues } from './materials.js';
import type { BuilderMaterialLibraryRow, TimerId } from './state.js';
import { generation, type Lease } from './state-lease.js';
import { stateOwner } from './state-owner.js';

interface SettingsFields {
  BUILDER_SETTINGS: BuilderSettingsDocument;
  _builderSettingsLoadStatus: SettingsLoadStatus;
  MATERIAL_REFERENCE_DOC: MaterialReferenceDocument | null;
  MATERIAL_REFERENCES: Record<string, Partial<MaterialValues>>;
  MATERIAL_LIBRARY_NAMES: Record<string, string>;
  _settingsSaveQueued: boolean;
  _settingsSaveError: boolean;
  _settingsPost: TimerId | null;
  _settingsSavePending: number;
  MATERIAL_LIBRARY_REV: number;
  _cfgCameraDirFromSettings: boolean;
  _materialReferenceStaticFallback: boolean;
  materialReferenceLoadError: string;
  cfgCamDir?: number[];
  MATERIAL_LIBRARY: BuilderMaterialLibraryRow[];
}

const owner = stateOwner<SettingsFields>();
export const SETTINGS_STATE: Readonly<SettingsFields> = owner.state;
export const setSettings = owner.set;
export const unsetSettings = owner.unset;

const settingsLoads = generation();
export function beginSettingsLoad(): Lease {
  return settingsLoads.begin();
}
