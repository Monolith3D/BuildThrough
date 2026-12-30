import { builderSettingsSkeleton, normalizeBuilderSettingsDoc, type BuilderSettingsDocument } from './builder-settings-document.ts';
export { normalizeBuilderSettingsDoc, type BuilderSettingsDocument } from './builder-settings-document.ts';
import { SETTINGS_STATE, beginSettingsLoad, setSettings } from './state-settings.ts';
import { fetchApiOrStaticDoc } from './doc-loader.ts';

export async function loadBuilderSettings(): Promise<BuilderSettingsDocument> {
  const lease = beginSettingsLoad();
  const { doc, failure, stale } = await fetchApiOrStaticDoc({
    apiUrl: '/load-settings?name=builder', staticPath: 'variants/_settings/builder.json', apiLabel: 'load-settings', staticLabel: 'settings file', checkBundle: true, acceptApi: Boolean, owns: () => lease.current()
  });
  if (stale) return SETTINGS_STATE.BUILDER_SETTINGS;
  if (!doc && failure) console.warn('[builder] settings: ' + failure);
  return setSettings('BUILDER_SETTINGS', normalizeBuilderSettingsDoc(doc || builderSettingsSkeleton()));
}
