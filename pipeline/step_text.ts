import { at } from '../server/checked.ts';

type StepArg = null | number | string | StepRef | StepEnum | StepTyped | StepArg[];
interface StepRef { ref: number }
interface StepEnum { enum: string }
interface StepTyped { typed: string; args: StepArg[] }

export interface StepEntity {
  id: number;
  rank: number;
  type: string;
  start: number;
}

const SPACE = new Set([' ', '\n', '\r', '\t']);

function closeParen(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i += 1) {
    const c = text[i];
    if (c === "'") {
      i += 1;
      for (; i < text.length; i += 1) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") { i += 1; continue; }
          break;
        }
      }
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

export function decodeStepString(raw: string): string {
  const bytes: number[] = [];
  const out: string[] = [];
  const flush = (): void => {
    if (!bytes.length) return;
    out.push(Buffer.from(bytes).toString('utf8'));
    bytes.length = 0;
  };
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charAt(i);
    if (c === '\r' || c === '\n') continue;
    if (c === "'" && raw[i + 1] === "'") { bytes.push(0x27); i += 1; continue; }
    if (c === '\\') {
      const rest = raw.slice(i);
      if (rest.startsWith('\\\\')) { bytes.push(0x5c); i += 1; continue; }
      let match = /^\\X\\([0-9A-Fa-f]{2})/.exec(rest);
      if (match) { flush(); out.push(String.fromCharCode(parseInt(at(match, 1), 16))); i += match[0].length - 1; continue; }
      match = /^\\S\\(.)/s.exec(rest);
      if (match) { flush(); out.push(String.fromCharCode(at(match, 1).charCodeAt(0) + 128)); i += match[0].length - 1; continue; }
      match = /^\\X2\\((?:[0-9A-Fa-f]{4})*)\\X0\\/.exec(rest);
      if (match) {
        flush();
        const hex = at(match, 1);
        const units: number[] = [];
        for (let k = 0; k < hex.length; k += 4) units.push(parseInt(hex.slice(k, k + 4), 16));
        out.push(String.fromCharCode(...units));
        i += match[0].length - 1;
        continue;
      }
      match = /^\\X4\\((?:[0-9A-Fa-f]{8})*)\\X0\\/.exec(rest);
      if (match) {
        flush();
        const hex = at(match, 1);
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

function parameters(text: string, at: number): [StepArg[], number] {
  const out: StepArg[] = [];
  let i = at + 1;
  for (;;) {
    while (i < text.length && (SPACE.has(text.charAt(i)) || text[i] === ',')) i += 1;
    const c = text[i];
    if (c === undefined) return [out, i];
    if (c === ')') return [out, i + 1];
    if (c === "'") {
      let k = i + 1;
      for (;;) {
        const close = text.indexOf("'", k);
        if (close < 0) { k = text.length; break; }
        if (text[close + 1] === "'") { k = close + 2; continue; }
        k = close;
        break;
      }
      out.push(decodeStepString(text.slice(i + 1, k)));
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
      const [list, k] = parameters(text, i);
      out.push(list);
      i = k;
      continue;
    }
    if (c === '$' || c === '*') { out.push(null); i += 1; continue; }
    if (c === '.') {
      const close = text.indexOf('.', i + 1);
      out.push({ enum: text.slice(i + 1, close) });
      i = close + 1;
      continue;
    }
    let k = i;
    while (k < text.length && text[k] !== ',' && text[k] !== '(' && text[k] !== ')') k += 1;
    const token = text.slice(i, k).trim();
    if (text[k] === '(') {
      const [list, next] = parameters(text, k);
      out.push({ typed: token, args: list });
      i = next;
      continue;
    }
    out.push(Number(token));
    i = k;
  }
}

export class StepFile {
  readonly text: string;
  readonly entities = new Map<number, StepEntity>();
  readonly byRank: StepEntity[] = [];
  private readonly argCache = new Map<number, StepArg[]>();
  private readonly partCache = new Map<number, Map<string, StepArg[]>>();

  constructor(bytes: Uint8Array) {
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
    this.text = text;
    const data = /(^|[;\s])DATA\s*(\([^)]*\))?\s*;/m.exec(text);
    if (!data) throw new Error('not a STEP file (no DATA section)');
    const head = /\s*(?:\/\*[\s\S]*?\*\/\s*)*#(\d+)\s*=\s*/y;
    let at = data.index + data[0].length;
    let rank = 0;
    for (;;) {
      head.lastIndex = at;
      const match = head.exec(text);
      if (!match) break;
      const id = Number(match[1]);
      const i = head.lastIndex;
      let open = i, type = '';
      if (text[i] !== '(') {
        let j = i;
        while (j < text.length && text[j] !== '(' && !SPACE.has(text.charAt(j))) j += 1;
        type = text.slice(i, j);
        while (j < text.length && text[j] !== '(') j += 1;
        open = j;
      }
      rank += 1;
      const entity = { id, rank, type, start: open };
      this.entities.set(id, entity);
      this.byRank.push(entity);
      at = closeParen(text, open);
      const semi = text.indexOf(';', at);
      at = semi < 0 ? text.length : semi + 1;
    }
  }

  get(id: number | null | undefined): StepEntity | undefined {
    return id == null ? undefined : this.entities.get(id);
  }

  args(entity: StepEntity): StepArg[] {
    let cached = this.argCache.get(entity.id);
    if (!cached) {
      cached = entity.type ? parameters(this.text, entity.start)[0] : [];
      this.argCache.set(entity.id, cached);
    }
    return cached;
  }

  parts(entity: StepEntity): Map<string, StepArg[]> {
    let cached = this.partCache.get(entity.id);
    if (!cached) {
      cached = new Map();
      if (!entity.type) {
        const body = this.text;
        let k = entity.start + 1;
        for (;;) {
          while (k < body.length && SPACE.has(body.charAt(k))) k += 1;
          if (k >= body.length || body[k] === ')') break;
          let j = k;
          while (j < body.length && body[j] !== '(') j += 1;
          const type = body.slice(k, j).trim();
          const [list, next] = parameters(body, j);
          cached.set(type, list);
          k = next;
        }
      }
      this.partCache.set(entity.id, cached);
    }
    return cached;
  }

  types(entity: StepEntity): string[] {
    return entity.type ? [entity.type] : [...this.parts(entity).keys()];
  }
}

export const refOf = (value: StepArg | undefined): number | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && 'ref' in value ? value.ref : null;

export const textOf = (value: StepArg | undefined): string | null => (typeof value === 'string' ? value : null);

export const listOf = (value: StepArg | undefined): StepArg[] => (Array.isArray(value) ? value : []);

export const numberOf = (value: StepArg | undefined): number | null => (typeof value === 'number' ? value : null);
