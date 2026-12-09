import { filledText } from '../server/json_value.ts';
import { WHITESPACE, trimText } from '../server/text.ts';

const DASH = new RegExp(`${WHITESPACE}*-${WHITESPACE}*`, 'g');
const SPACES = new RegExp(`${WHITESPACE}+`, 'g');

export function displayMaterialName(value: unknown): string {
  let text = trimText(filledText(value)).replace(/_/g, ' ');
  text = text.replace(DASH, ' - ');
  return trimText(text.replace(SPACES, ' '));
}

export function canonicalMaterialKey(value: unknown): string {
  let text = displayMaterialName(value).toLowerCase();
  text = text.replace(/[^a-z0-9]+/g, '-');
  return text.replace(/^-+|-+$/g, '');
}

function stripNumericSuffixKey(key: string): string {
  return key.replace(/-\p{Nd}+$/u, '').replace(/^-+|-+$/g, '');
}

export function presetKeyForName(name: unknown, presets: Iterable<string>): string | null {
  const want = canonicalMaterialKey(name);
  if (!want) return null;
  const stripped = stripNumericSuffixKey(want);
  for (const key of presets) {
    const have = canonicalMaterialKey(key);
    if (have === want || have === stripped) return key;
  }
  return null;
}

export function normalizedMaterialName(name: unknown, presets: Iterable<string> | null = null): string {
  if (trimText(filledText(name)) === '_unmapped') return '_unmapped';
  if (presets) {
    const keys = [...presets];
    if (keys.length) {
      const preset = presetKeyForName(name, keys);
      if (preset) return preset;
    }
  }
  return displayMaterialName(name);
}
