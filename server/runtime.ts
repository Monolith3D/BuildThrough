import crypto from 'node:crypto';

export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  microsecond: number;
  offsetMinutes: number | null
}
export interface RuntimeSource {
  time(): number;
  utcNow(): WallTime;
  localNow(): WallTime;
  uuid4Hex(): string;
  tokenHex(nbytes: number): string;
  tokenUrlsafe(nbytes: number): string;
  tempName(): string;
}

const TEMP_CHARACTERS = 'abcdefghijklmnopqrstuvwxyz0123456789_';
const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
const offsetText = (minutes: number, separator: string): string => `${minutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(minutes) / 60))}${separator}${pad(Math.abs(minutes) % 60)}`;

function wallTime(utc: boolean): WallTime {
  const d = new Date(), micro = d.getMilliseconds() * 1000 + Number(process.hrtime.bigint() % 1000n);
  return utc
    ? { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(), microsecond: micro, offsetMinutes: 0 }
    : { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds(), microsecond: micro, offsetMinutes: null };
}

const SYSTEM_RUNTIME: RuntimeSource = {
  time: () => Date.now() / 1000,
  utcNow: () => wallTime(true),
  localNow: () => wallTime(false),
  uuid4Hex: () => crypto.randomUUID().replace(/-/g, ''),
  tokenHex: nbytes => crypto.randomBytes(nbytes).toString('hex'),
  tokenUrlsafe: nbytes => crypto.randomBytes(nbytes).toString('base64url'),
  tempName: () => [...crypto.randomBytes(8)].map(b => TEMP_CHARACTERS[b % TEMP_CHARACTERS.length]).join(''),
};

export const runtime = (): RuntimeSource => SYSTEM_RUNTIME;
export const withoutMicroseconds = (time: WallTime): WallTime => ({ ...time, microsecond: 0 });

export function isoformat(time: WallTime, timespec: 'auto' | 'seconds' | 'milliseconds' | 'microseconds' = 'auto', separator = 'T'): string {
  let text = `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}${separator}${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`;
  if (timespec === 'microseconds' || (timespec === 'auto' && time.microsecond)) text += '.' + pad(time.microsecond, 6);
  else if (timespec === 'milliseconds') text += '.' + pad(Math.floor(time.microsecond / 1000), 3);
  return time.offsetMinutes !== null ? text + offsetText(time.offsetMinutes, ':') : text;
}

export function strftime(time: WallTime, format: string): string {
  const fields: Record<string, () => string> = {
    Y: () => pad(time.year, 4), m: () => pad(time.month), d: () => pad(time.day), H: () => pad(time.hour),
    M: () => pad(time.minute), S: () => pad(time.second), f: () => pad(time.microsecond, 6),
    z: () => time.offsetMinutes === null ? '' : offsetText(time.offsetMinutes, ''), Z: () => time.offsetMinutes === null ? '' : 'UTC',
  };
  return format.replace(/%([YmdHMSfzZ%])/g, (_, code: string) => fields[code]?.() ?? '%');
}
