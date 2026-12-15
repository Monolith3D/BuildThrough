import { canonicalMaterialKey, displayMaterialName } from '../core/material-identity.ts';
import { filledText } from '../server/json_value.ts';
import { trimText } from '../server/text.ts';

export { canonicalMaterialKey, displayMaterialName };

export function presetKeyForName(name: unknown, presets: Iterable<string>): string | null {
  const want = canonicalMaterialKey(name);
  if (!want) return null;
  const stripped = want.replace(/-\p{Nd}+$/u, '').replace(/^-+|-+$/g, '');
  for (const key of presets) {
    const have = canonicalMaterialKey(key);
    if (have === want || have === stripped) return key;
  }
  return null;
}

export function normalizedMaterialName(name: unknown, presets: Iterable<string> | null = null): string {
  if (trimText(filledText(name)) === '_unmapped') return '_unmapped';
  if (presets) {
    const preset = presetKeyForName(name, [...presets]);
    if (preset) return preset;
  }
  return displayMaterialName(name);
}
