import { projectRecords } from './project-links.js';
import { builderSettingsSkeleton, cleanBoolMap, cleanDir, cleanNestedBoolMap, normalizeBuilderSettingsDoc, type BuilderSettingsDocument } from './builder-settings-document.js';
export { normalizeBuilderSettingsDoc, type BuilderSettingsDocument } from './builder-settings-document.js';
import { SETTINGS_STATE, beginSettingsLoad, setSettings, unsetSettings } from './state-settings.js';
import { builderPage, staticBundleId, fetchData } from './data-transport.js';
import { isRecord } from './doc-check.js';
import { errorMessage } from './doc-loader.js';

const LSBUILDER_SETTINGS = 'monolith_builder_settings_v1';
const LSPROJECTS_LEGACY = 'monolith_builder_project_availability_v1';
const LSPHASE_SURFACES_LEGACY = 'monolith_builder_phase_surface_availability_v1';
const LSUI_LEGACY = 'monolith_studio_ui_v1';
export interface SettingsLoadStatus { reason: string; detail: string; recoveryAvailable: boolean }
const BUILDER_DEPLOY = builderPage();

function readJsonLocal(key: string): unknown {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}
const mergeSettings = (base: BuilderSettingsDocument, top: BuilderSettingsDocument) => normalizeBuilderSettingsDoc({
  ...base, ...top,
  projectAvailability: { ...base.projectAvailability, ...top.projectAvailability },
  phaseSurfaces: { ...base.phaseSurfaces, ...top.phaseSurfaces },
  cfgCameraDir: cleanDir(top.cfgCameraDir) || cleanDir(base.cfgCameraDir)
});
function localSettingsDoc() {
  const ui = readJsonLocal(LSUI_LEGACY), legacy = builderSettingsSkeleton();
  legacy.projectAvailability = cleanBoolMap(readJsonLocal(LSPROJECTS_LEGACY));
  legacy.phaseSurfaces = cleanNestedBoolMap(readJsonLocal(LSPHASE_SURFACES_LEGACY));
  legacy.cfgCameraDir = isRecord(ui) ? cleanDir(ui.cfgCamDir) : null;
  const local = mergeSettings(legacy, normalizeBuilderSettingsDoc(readJsonLocal(LSBUILDER_SETTINGS)));
  for (const key of ['projectAvailability', 'phaseSurfaces', 'stageReleases', 'projectPresentation', 'withheldSurfacePaths', 'unlistedSurfaces'] as const) {
    const map = local[key];
    if (isRecord(map)) Object.assign(local, { [key]: projectRecords(map) });
  }
  return local;
}
function localContributesToDurable(durable: BuilderSettingsDocument, local: BuilderSettingsDocument) {
  if (Object.keys(local.projectAvailability).some(key => !Object.hasOwn(durable.projectAvailability, key))) return true;
  for (const [project, surfaces] of Object.entries(local.phaseSurfaces)) {
    const durableProject = durable.phaseSurfaces[project] || {};
    if (Object.keys(surfaces || {}).some(surface => !Object.hasOwn(durableProject, surface))) return true;
  }
  return Boolean(cleanDir(local.cfgCameraDir) && !cleanDir(durable.cfgCameraDir));
}
function installSettingsDoc(doc: unknown, status: SettingsLoadStatus | null | undefined) {
  setSettings('BUILDER_SETTINGS', normalizeBuilderSettingsDoc(doc));
  const cameraDir = cleanDir(SETTINGS_STATE.BUILDER_SETTINGS.cfgCameraDir);
  if (cameraDir) setSettings('cfgCamDir', cameraDir.slice()); else unsetSettings('cfgCamDir');
  setSettings('_cfgCameraDirFromSettings', !!cameraDir);
  setSettings('_builderSettingsLoadStatus', status || { reason: 'loaded', detail: '', recoveryAvailable: false });
  return SETTINGS_STATE.BUILDER_SETTINGS;
}
async function fetchJson(url: string): Promise<unknown> {
  const r = await fetchData(url);
  if (!r.ok) throw new Error(url + ' HTTP ' + r.status);
  return r.json();
}

export async function loadBuilderSettings() {
  const lease = beginSettingsLoad();
  let doc = null, failure = '';
  if (!staticBundleId()) try {
    const j = await fetchJson('/load-settings?name=builder');
    if (isRecord(j) && j.ok) doc = j.doc;
    else failure = (isRecord(j) && typeof j.error === 'string' && j.error) || 'load-settings returned not ok';
  } catch (e) { failure = errorMessage(e, 'load-settings failed'); }
  if (!doc) try {
    doc = await fetchJson('variants/_settings/builder.json');
    failure = '';
  }
    catch (e) { if (!failure) failure = errorMessage(e, 'settings file missing'); }
  if (!lease.current()) return SETTINGS_STATE.BUILDER_SETTINGS;
  if (doc) {
    let localMigration = false;
    if (!BUILDER_DEPLOY) {
      const durable = normalizeBuilderSettingsDoc(doc), local = localSettingsDoc();
      localMigration = localContributesToDurable(durable, local);
      doc = mergeSettings(local, durable);
    }
    return installSettingsDoc(doc, localMigration
      ? { reason: 'local-migration', detail: 'Legacy browser-only builder settings were merged into the editable settings document. Save builder settings before relying on deployed builder output.', recoveryAvailable: true }
      : { reason: 'loaded', detail: '', recoveryAvailable: false });
  }
  const local = BUILDER_DEPLOY ? null : localSettingsDoc();
  if (local && (Object.keys(local.projectAvailability).length || Object.keys(local.phaseSurfaces).length || cleanDir(local.cfgCameraDir)))
    return installSettingsDoc(local, { reason: failure ? 'load-error-cache' : 'missing-durable-cache', detail: failure, recoveryAvailable: true });
  return installSettingsDoc(builderSettingsSkeleton(), { reason: failure ? 'load-error' : 'missing-durable', detail: failure, recoveryAvailable: false });
}
