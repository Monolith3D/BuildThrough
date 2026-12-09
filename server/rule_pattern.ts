import { at } from './checked.ts';
import { WHITESPACE } from './text.ts';

const JS_SYNTAX = new Set(['^', '$', '.', '*', '+', '?', '(', ')', '[', ']', '{', '}', '|', '/']);
const SPACE_CLASS = WHITESPACE.slice(1, -1);
const CACHE = new Map<string, RegExp>();

function unsupported(what: string): never {
  throw new SyntaxError(`pattern uses ${what}, which the Python pattern port does not translate`);
}

export function rulePattern(pattern: string, ignoreCase = false): RegExp {
  const key = (ignoreCase ? 'i' : '-') + pattern;
  const cached = CACHE.get(key);
  if (cached) return cached;
  const chars = [...pattern];
  let out = '';
  let inClass = false;
  let flags = 'u' + (ignoreCase ? 'i' : '');
  let index = 0;
  const lead = /^\(\?([aiLmsux]+)\)/.exec(pattern);
  if (lead) {
    const inline = lead[1] ?? '';
    if (/[^iu]/.test(inline)) unsupported(`the inline flags (?${inline})`);
    if (inline.includes('i') && !flags.includes('i')) flags += 'i';
    index = [...lead[0]].length;
  }
  while (index < chars.length) {
    const char = at(chars, index);
    if (char === '\\') {
      const next = chars[index + 1];
      if (next === undefined) throw new SyntaxError('bad escape (end of pattern)');
      index += 2;
      if (next === 'd') out += '\\p{Nd}';
      else if (next === 'D') out += inClass ? unsupported('\\D in a class') : '\\P{Nd}';
      else if (next === 'w') out += inClass ? '\\p{L}\\p{N}_' : '[\\p{L}\\p{N}_]';
      else if (next === 'W') out += inClass ? unsupported('\\W in a class') : '[^\\p{L}\\p{N}_]';
      else if (next === 's') out += inClass ? SPACE_CLASS : `[${SPACE_CLASS}]`;
      else if (next === 'S') out += inClass ? unsupported('\\S in a class') : `[^${SPACE_CLASS}]`;
      else if (next === 'A') out += '(?<![\\s\\S])';
      else if (next === 'Z') out += '(?![\\s\\S])';
      else if (/[0-9bBnrtfvx]/.test(next)) out += '\\' + next;
      else if (next === 'u' || next === 'U') {
        const width = next === 'u' ? 4 : 8;
        const hex = chars.slice(index, index + width).join('');
        if (hex.length !== width || !/^[0-9a-fA-F]+$/.test(hex)) throw new SyntaxError(`incomplete escape \\${next}${hex}`);
        out += '\\u{' + hex + '}';
        index += width;
      } else if (/[A-Za-z]/.test(next)) throw new SyntaxError(`bad escape \\${next}`);
      else if (JS_SYNTAX.has(next) || (inClass && next === '-')) out += '\\' + next;
      else out += '\\u{' + (next.codePointAt(0) ?? 0).toString(16) + '}';
      continue;
    }
    if (inClass) {
      if (char === ']') inClass = false;
      out += char === '[' ? '\\[' : char;
      index += 1;
      continue;
    }
    if (char === '[') {
      inClass = true;
      out += '[';
      index += 1;
      if (chars[index] === '^') { out += '^'; index += 1; }
      if (chars[index] === ']') { out += '\\]'; index += 1; }
      continue;
    }
    if (char === '{') {
      const quantifier = /^\{\d*(,\d*)?\}/.exec(chars.slice(index).join(''));
      if (quantifier && !/^\{,?\}$/.test(quantifier[0])) {
        out += quantifier[0].startsWith('{,') ? '{0' + quantifier[0].slice(1) : quantifier[0];
        index += quantifier[0].length;
        continue;
      }
      out += '\\{';
    } else if (char === '}') out += '\\}';
    else if (char === '$') out += '(?=\\n?$)';
    else if (char === '.') out += '[^\\n]';
    else if (char === '(' && chars[index + 1] === '?' && chars[index + 2] === 'P' && chars[index + 3] === '<') {
      out += '(?<';
      index += 4;
      continue;
    } else if (char === '(' && chars[index + 1] === '?' && chars[index + 2] === 'P' && chars[index + 3] === '=') {
      const end = chars.indexOf(')', index);
      if (end < 0) throw new SyntaxError('missing ), unterminated name');
      out += '\\k<' + chars.slice(index + 4, end).join('') + '>';
      index = end + 1;
      continue;
    } else out += char;
    index += 1;
  }
  const compiled = new RegExp(out, flags);
  CACHE.set(key, compiled);
  return compiled;
}
