const SPACE = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const SPACE_START = new RegExp(`^[${SPACE}]+`);
const SPACE_END = new RegExp(`[${SPACE}]+$`);

export const WHITESPACE = `[${SPACE}]`;

export function trimText(text: string): string {
  return text.replace(SPACE_START, '').replace(SPACE_END, '');
}

export function splitWords(text: string): string[] {
  return text.split(new RegExp(`${WHITESPACE}+`)).filter(Boolean);
}

export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u{2028}\u{2029}]/u);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function codePointLength(text: string): number {
  let count = 0;
  for (const _char of text) count++;
  return count;
}

const FOLDS: Record<string, string> = { 'ß': 'ss', 'ẞ': 'ss', 'ſ': 's', 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' };

export function foldCase(text: string): string {
  return text.toLowerCase().replace(/[ßẞſﬀ-ﬆ]/g, char => FOLDS[char] ?? char);
}

export function sani(value: unknown): string {
  return String(value ?? '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
}
