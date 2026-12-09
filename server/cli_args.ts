import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { at } from './checked.ts';

interface OptionSpec {
  flag: string;
  dest: string;
  required: boolean;
  kind: 'value' | 'store_true' | 'append';
  type: 'str' | 'int' | 'float';
  choices: string[] | null;
  fallback: unknown;
  help: string;
  metavar: string;
}

interface PositionalSpec {
  dest: string;
  choices: string[] | null;
  optional: boolean;
  help: string;
}

export class CliParser {
  private readonly prog: string;
  private readonly description: string;
  private readonly options: OptionSpec[] = [];
  private readonly positionals: PositionalSpec[] = [];

  constructor(prog: string, description = '') {
    this.prog = prog;
    this.description = description;
  }

  option(flag: string, spec: { required?: boolean; action?: 'store_true' | 'append'; type?: 'str' | 'int' | 'float'; choices?: string[]; default?: unknown; help?: string; dest?: string } = {}): this {
    const dest = spec.dest ?? flag.replace(/^-+/, '').replace(/-/g, '_');
    this.options.push({
      flag, dest, required: spec.required ?? false,
      kind: spec.action === 'store_true' ? 'store_true' : spec.action === 'append' ? 'append' : 'value',
      type: spec.type ?? 'str', choices: spec.choices ?? null,
      fallback: spec.action === 'store_true' ? (spec.default ?? false) : spec.action === 'append' ? (spec.default ?? []) : (spec.default ?? null),
      help: spec.help ?? '', metavar: dest.toUpperCase(),
    });
    return this;
  }

  positional(dest: string, spec: { choices?: string[]; optional?: boolean; help?: string } = {}): this {
    this.positionals.push({ dest, choices: spec.choices ?? null, optional: spec.optional ?? false, help: spec.help ?? '' });
    return this;
  }

  usage(): string {
    const parts = ['[-h]'];
    for (const option of this.options) {
      const shown = option.kind === 'store_true' ? option.flag : `${option.flag} ${option.choices ? '{' + option.choices.join(',') + '}' : option.metavar}`;
      parts.push(option.required ? shown : `[${shown}]`);
    }
    for (const positional of this.positionals) {
      const shown = positional.choices ? '{' + positional.choices.join(',') + '}' : positional.dest;
      parts.push(positional.optional ? `[${shown}]` : shown);
    }
    return `usage: ${this.prog} ${parts.join(' ')}`;
  }

  private fail(message: string): never {
    process.stderr.write(`${this.usage()}\n${this.prog}: error: ${message}\n`);
    process.exit(2);
  }

  private convert(option: OptionSpec, raw: string): unknown {
    if (option.type === 'int') {
      if (!/^[+-]?\d+$/.test(raw.trim())) this.fail(`${option.flag}: ${JSON.stringify(raw)} is not an integer`);
      return Number(raw.trim());
    }
    if (option.type === 'float') {
      const value = Number(raw);
      if (raw.trim() === '' || Number.isNaN(value)) this.fail(`${option.flag}: ${JSON.stringify(raw)} is not a number`);
      return value;
    }
    if (option.choices && !option.choices.includes(raw)) {
      this.fail(`${option.flag}: ${JSON.stringify(raw)} is not one of ${option.choices.join(', ')}`);
    }
    return raw;
  }

  parse(argv: string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const option of this.options) out[option.dest] = Array.isArray(option.fallback) ? [...(option.fallback as unknown[])] : option.fallback;
    const seen = new Set<string>();
    const loose: string[] = [];
    for (let index = 0; index < argv.length; index++) {
      const token = at(argv, index);
      if (token === '-h' || token === '--help') {
        process.stdout.write(`${this.usage()}\n\n${this.description ? this.description + '\n\n' : ''}`);
        process.exit(0);
      }
      if (token.startsWith('--')) {
        const [flag, inline] = token.includes('=') ? [token.slice(0, token.indexOf('=')), token.slice(token.indexOf('=') + 1)] : [token, undefined];
        const option = this.options.find(entry => entry.flag === flag)
          ?? this.options.filter(entry => entry.flag.startsWith(flag)).reduce<OptionSpec | undefined>((found, entry, _i, all) => (all.length === 1 ? entry : found), undefined);
        if (!option) {
          loose.push(token);
          continue;
        }
        seen.add(option.dest);
        if (option.kind === 'store_true') {
          out[option.dest] = true;
          continue;
        }
        const raw = inline ?? argv[++index];
        if (raw === undefined) this.fail(`${option.flag} needs a value`);
        const value = this.convert(option, raw);
        if (option.kind === 'append') (out[option.dest] as unknown[]).push(value);
        else out[option.dest] = value;
        continue;
      }
      loose.push(token);
    }
    const unknown: string[] = [];
    let next = 0;
    for (const token of loose) {
      const positional = this.positionals[next];
      if (!positional || token.startsWith('--')) {
        unknown.push(token);
        continue;
      }
      if (positional.choices && !positional.choices.includes(token)) {
        this.fail(`${positional.dest}: ${JSON.stringify(token)} is not one of ${positional.choices.join(', ')}`);
      }
      out[positional.dest] = token;
      next++;
    }
    const missing = [
      ...this.options.filter(option => option.required && !seen.has(option.dest)).map(option => option.flag),
      ...this.positionals.slice(next).filter(positional => !positional.optional).map(positional => positional.dest),
    ];
    if (missing.length) this.fail(`missing required arguments: ${missing.join(', ')}`);
    for (const positional of this.positionals.slice(next)) out[positional.dest] = null;
    if (unknown.length) this.fail(`unknown arguments: ${unknown.join(' ')}`);
    return out;
  }
}

export function runCli(moduleUrl: string, main: (argv: string[]) => number | Promise<number>): void {
  const entry = process.argv[1];
  if (!entry || path.resolve(entry) !== fileURLToPath(moduleUrl)) return;
  Promise.resolve(main(process.argv.slice(2))).then(code => { process.exitCode = code; }, (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
