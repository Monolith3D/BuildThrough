import crypto from 'node:crypto';

export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  microsecond: number;
  offsetMinutes: number | null;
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

function wallTime(date: Date, micro: number, utc: boolean): WallTime {
  return utc
    ? { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: date.getUTCHours(),
        minute: date.getUTCMinutes(), second: date.getUTCSeconds(), microsecond: micro, offsetMinutes: 0 }
    : { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), hour: date.getHours(),
        minute: date.getMinutes(), second: date.getSeconds(), microsecond: micro, offsetMinutes: null };
}

function microsecondOf(date: Date): number {
  // Sub-millisecond digits from monotonic clock so stamps within one millisecond still differ.
  const sub = Number(process.hrtime.bigint() % 1000n);
  return date.getMilliseconds() * 1000 + sub;
}

const SYSTEM_RUNTIME: RuntimeSource = {
  time: () => Date.now() / 1000,
  utcNow() {
    const date = new Date();
    return wallTime(date, microsecondOf(date), true);
  },
  localNow() {
    const date = new Date();
    return wallTime(date, microsecondOf(date), false);
  },
  uuid4Hex: () => crypto.randomUUID().replace(/-/g, ''),
  tokenHex: nbytes => crypto.randomBytes(nbytes).toString('hex'),
  tokenUrlsafe: nbytes => crypto.randomBytes(nbytes).toString('base64url'),
  tempName() {
    const bytes = crypto.randomBytes(8);
    let out = '';
    for (const byte of bytes) out += TEMP_CHARACTERS[byte % TEMP_CHARACTERS.length];
    return out;
  },
};

export function runtime(): RuntimeSource {
  return SYSTEM_RUNTIME;
}

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

export function isoformat(time: WallTime, timespec: 'auto' | 'seconds' | 'milliseconds' | 'microseconds' = 'auto', separator = 'T'): string {
  let text = `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}${separator}${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`;
  if (timespec === 'microseconds' || (timespec === 'auto' && time.microsecond)) text += '.' + pad(time.microsecond, 6);
  else if (timespec === 'milliseconds') text += '.' + pad(Math.floor(time.microsecond / 1000), 3);
  if (time.offsetMinutes !== null) text += offsetText(time.offsetMinutes, ':');
  return text;
}

function offsetText(minutes: number, separator: string): string {
  const sign = minutes < 0 ? '-' : '+';
  const value = Math.abs(minutes);
  return `${sign}${pad(Math.floor(value / 60))}${separator}${pad(value % 60)}`;
}

export function withoutMicroseconds(time: WallTime): WallTime {
  return { ...time, microsecond: 0 };
}

export function strftime(time: WallTime, format: string): string {
  return format.replace(/%([YmdHMSfzZ%])/g, (_match, code: string) => {
    switch (code) {
      case 'Y': return pad(time.year, 4);
      case 'm': return pad(time.month);
      case 'd': return pad(time.day);
      case 'H': return pad(time.hour);
      case 'M': return pad(time.minute);
      case 'S': return pad(time.second);
      case 'f': return pad(time.microsecond, 6);
      case 'z': return time.offsetMinutes === null ? '' : offsetText(time.offsetMinutes, '');
      case 'Z': return time.offsetMinutes === null ? '' : 'UTC';
      default: return '%';
    }
  });
}
