type ThemeCopy = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface Theme {
  name: string;
  wordmark: string;
  lockups: Readonly<Record<string, string>>;
  prefix: string;
  publicOrigin: string;
  copy: ThemeCopy;
}

export const NEUTRAL_THEME: Theme = Object.freeze({ name: 'BuildThrough', wordmark: '', lockups: {}, prefix: '', publicOrigin: '', copy: {} });

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): boolean => isRecord(value) && Object.values(value).every(item => typeof item === 'string');

export function parseTheme(value: unknown): Theme {
  if (!isRecord(value)) throw new TypeError('A theme is a JSON object');
  const out: Record<string, unknown> = { ...NEUTRAL_THEME };
  for (const [key, item] of Object.entries(value)) {
    const fits = key === 'lockups' ? strings(item)
      : key === 'copy' ? isRecord(item) && Object.values(item).every(strings)
        : Object.hasOwn(NEUTRAL_THEME, key) && typeof item === 'string';
    if (!fits) throw new TypeError(`Theme field ${key} is not one of its fields, or not of its shape`);
    out[key] = item;
  }
  if (out.publicOrigin) new URL(String(out.publicOrigin));
  return Object.freeze(out) as unknown as Theme;
}

function pageTheme(): Theme {
  const text = typeof document === 'undefined' ? null : document.getElementById?.('builder-brand')?.textContent;
  return text ? parseTheme(JSON.parse(text)) : NEUTRAL_THEME;
}

export const THEME: Theme = pageTheme();
