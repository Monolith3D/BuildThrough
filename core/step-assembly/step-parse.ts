export type StepArg = null | number | string | { ref: number } | { enum: string } | { typed: string; args: StepArg[] } | StepArg[];

export interface StepEntityHeader {
  id: number;
  rank: number;
  type: string;
  from: number;
  start: number;
  end: number;
}

export const STEP_PREDEFINED_COLORS: Readonly<Record<string, readonly [number, number, number]>> = {
  black: [0, 0, 0], white: [1, 1, 1], red: [1, 0, 0], green: [0, 1, 0],
  blue: [0, 0, 1], yellow: [1, 1, 0], magenta: [1, 0, 1], cyan: [0, 1, 1],
};

const SPACE = new Set([' ', '\n', '\r', '\t']);
const UTF8 = new TextDecoder('utf-8', { ignoreBOM: true });

export function decodeStepString(raw: string): string {
  const bytes: number[] = [];
  const out: string[] = [];
  const flush = (): void => {
    if (!bytes.length) return;
    out.push(UTF8.decode(Uint8Array.from(bytes)));
    bytes.length = 0;
  };
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charAt(i);
    if (c === '\r' || c === '\n') continue;
    if (c === "'" && raw[i + 1] === "'") {
      bytes.push(0x27);
      i += 1;
      continue;
    }
    if (c === '\\') {
      const rest = raw.slice(i);
      if (rest.startsWith('\\\\')) {
        bytes.push(0x5c);
        i += 1;
        continue;
      }
      let match = /^\\X\\([0-9A-Fa-f]{2})/.exec(rest);
      if (match) {
        flush();
        out.push(String.fromCharCode(parseInt(match[1] ?? '', 16)));
        i += match[0].length - 1;
        continue;
      }
      match = /^\\S\\(.)/s.exec(rest);
      if (match) {
        flush();
        out.push(String.fromCharCode((match[1] ?? '').charCodeAt(0) + 128));
        i += match[0].length - 1;
        continue;
      }
      match = /^\\X2\\((?:[0-9A-Fa-f]{4})*)\\X0\\/.exec(rest);
      if (match) {
        flush();
        const hex = match[1] ?? '';
        const units: number[] = [];
        for (let k = 0; k < hex.length; k += 4) units.push(parseInt(hex.slice(k, k + 4), 16));
        out.push(String.fromCharCode(...units));
        i += match[0].length - 1;
        continue;
      }
      match = /^\\X4\\((?:[0-9A-Fa-f]{8})*)\\X0\\/.exec(rest);
      if (match) {
        flush();
        const hex = match[1] ?? '';
        for (let k = 0; k < hex.length; k += 8) out.push(String.fromCodePoint(parseInt(hex.slice(k, k + 8), 16)));
        i += match[0].length - 1;
        continue;
      }
    }
    bytes.push(c.charCodeAt(0) & 0xff);
  }
  flush();
  return out.join('');
}

function entityEnds(text: string): (from: number) => number {
  let quote = -1;
  return from => {
    for (let i = from; ;) {
      const semi = text.indexOf(';', i);
      if (semi < 0) return text.length;
      if (quote < i) quote = text.indexOf("'", i);
      if (quote < 0) quote = text.length;
      if (semi < quote) return semi + 1;
      let close = text.indexOf("'", quote + 1);
      while (close >= 0 && text[close + 1] === "'") close = text.indexOf("'", close + 2);
      if (close < 0) return text.length;
      i = close + 1;
    }
  };
}

export function parseStepParameters(text: string, open: number, decodeString?: (raw: string) => string): [StepArg[], number] {
  const out: StepArg[] = [];
  let i = open + 1;
  for (; ;) {
    while (i < text.length && (SPACE.has(text.charAt(i)) || text[i] === ',')) i += 1;
    const c = text[i];
    if (c === undefined) return [out, i];
    if (c === ')') return [out, i + 1];
    if (c === "'") {
      let k = i + 1;
      for (; ;) {
        const close = text.indexOf("'", k);
        if (close < 0) {
          k = text.length;
          break;
        }
        if (text[close + 1] === "'") {
          k = close + 2;
          continue;
        }
        k = close;
        break;
      }
      const raw = text.slice(i + 1, k);
      out.push(decodeString ? decodeString(raw) : raw.includes("''") ? raw.replaceAll("''", "'") : raw);
      i = k + 1;
      continue;
    }
    if (c === '#') {
      let k = i + 1;
      while (k < text.length && text.charAt(k) >= '0' && text.charAt(k) <= '9') k += 1;
      out.push({ ref: Number(text.slice(i + 1, k)) });
      i = k;
      continue;
    }
    if (c === '(') {
      const [list, k] = parseStepParameters(text, i, decodeString);
      out.push(list);
      i = k;
      continue;
    }
    if (c === '$' || c === '*') {
      out.push(null);
      i += 1;
      continue;
    }
    if (c === '.') {
      const close = text.indexOf('.', i + 1);
      if (close < 0) return [out, text.length];
      out.push({ enum: text.slice(i + 1, close) });
      i = close + 1;
      continue;
    }
    let k = i;
    while (k < text.length && text[k] !== ',' && text[k] !== '(' && text[k] !== ')') k += 1;
    const token = text.slice(i, k).trim();
    if (text[k] === '(') {
      const [list, next] = parseStepParameters(text, k, decodeString);
      out.push({ typed: token, args: list });
      i = next;
      continue;
    }
    out.push(Number(token));
    i = k;
  }
}

export function parseComplexParts(text: string, open: number, decodeString?: (raw: string) => string): Map<string, StepArg[]> {
  const parts = new Map<string, StepArg[]>();
  let k = open + 1;
  for (; ;) {
    while (k < text.length && SPACE.has(text.charAt(k))) k += 1;
    if (k >= text.length || text[k] === ')' || text[k] === ';') break;
    let j = k;
    while (j < text.length && text[j] !== '(') j += 1;
    if (j >= text.length) break;
    const type = text.slice(k, j).trim();
    const [list, next] = parseStepParameters(text, j, decodeString);
    parts.set(type, list);
    k = next;
  }
  return parts;
}

const blank = (code: number): boolean => code <= 32;
function afterBlanks(text: string, from: number): number {
  let i = from;
  for (; ;) {
    while (i < text.length && blank(text.charCodeAt(i))) i++;
    if (!text.startsWith('/*', i)) return i;
    const close = text.indexOf('*/', i + 2);
    if (close < 0) return text.length;
    i = close + 2;
  }
}
export function scanStepEntities(text: string, visit: (entity: StepEntityHeader) => void): { header: string } {
  const data = /(^|[;\s])DATA\s*(\([^)]*\))?\s*;/m.exec(text);
  if (!data) throw new Error('not a STEP file (no DATA section)');
  const endOf = entityEnds(text), closing = /ENDSEC\s*;/y, opening = /DATA\s*(\([^)]*\))?\s*;/y;
  let from = afterBlanks(text, data.index + data[0].length), rank = 0;
  for (; ;) {
    if (text[from] !== '#') {
      closing.lastIndex = from;
      if (!closing.test(text)) throw new Error('it ends in the middle');
      opening.lastIndex = afterBlanks(text, closing.lastIndex);
      if (!opening.test(text)) break;
      from = afterBlanks(text, opening.lastIndex);
      continue;
    }
    const equals = text.indexOf('=', from), id = Number(text.slice(from + 1, equals)), begin = afterBlanks(text, equals + 1), start = text.indexOf('(', begin);
    if (equals < 0 || start < 0 || !Number.isInteger(id)) throw new Error('it ends in the middle');
    const end = endOf(start);
    rank += 1;
    visit({ id, rank, type: /^[^\s/]*/.exec(text.slice(begin, start))?.[0] ?? '', from, start, end });
    from = afterBlanks(text, end);
  }
  return { header: text.slice(0, data.index + (data[1] ?? '').length) };
}

export const refOf = (value: StepArg | undefined): number | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && 'ref' in value ? value.ref : null;

export const enumOf = (value: StepArg | undefined): string | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && 'enum' in value ? value.enum : null;

export const textOf = (value: StepArg | undefined): string | null => (typeof value === 'string' ? value : null);

export const listOf = (value: StepArg | undefined): StepArg[] => (Array.isArray(value) ? value : []);

export const numberOf = (value: StepArg | undefined): number | null => (typeof value === 'number' ? value : null);
