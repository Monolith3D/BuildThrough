interface Decimal { negative: boolean; digits: bigint; exponent: number }
const FLOAT_VIEW = new DataView(new ArrayBuffer(8));

function exactDecimal(value: number): Decimal {
  const negative = value < 0 || Object.is(value, -0);
  FLOAT_VIEW.setFloat64(0, Math.abs(value));
  const bits = FLOAT_VIEW.getBigUint64(0), biased = Number((bits >> 52n) & 0x7ffn);
  const mantissa = biased === 0 ? (bits & 0xfffffffffffffn) : ((bits & 0xfffffffffffffn) | (1n << 52n));
  const exp2 = biased === 0 ? -1074 : biased - 1075;
  return exp2 >= 0 ? { negative, digits: mantissa << BigInt(exp2), exponent: 0 } : { negative, digits: mantissa * 5n ** BigInt(-exp2), exponent: exp2 };
}

function roundToExponent(decimal: Decimal, target: number): bigint {
  if (decimal.exponent >= target) return decimal.digits * 10n ** BigInt(decimal.exponent - target);
  const scale = 10n ** BigInt(target - decimal.exponent);
  const q = decimal.digits / scale;
  const twice = (decimal.digits % scale) * 2n;
  return twice > scale || (twice === scale && q % 2n === 1n) ? q + 1n : q;
}

export function toFixedHalfEven(value: number, places: number): string {
  if (Number.isNaN(value)) return 'nan';
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf';
  const decimal = exactDecimal(value);
  let text = roundToExponent(decimal, -places).toString();
  if (places > 0) {
    text = text.padStart(places + 1, '0');
    text = text.slice(0, -places) + '.' + text.slice(-places);
  }
  return (decimal.negative ? '-' : '') + text;
}

export function roundHalfEven(value: number, places: number): number {
  if (!Number.isFinite(value)) return value;
  const decimal = exactDecimal(value);
  const result = Number(`${decimal.negative ? '-' : ''}${roundToExponent(decimal, -places).toString()}e${-places}`);
  return result === 0 && decimal.negative ? -0 : result;
}

export function roundHalfEvenToInteger(value: number): number {
  const decimal = exactDecimal(value), q = roundToExponent(decimal, 0);
  return Number(decimal.negative ? -q : q);
}

export function formatSignificant(value: number, precision = 6): string {
  if (Number.isNaN(value)) return 'nan';
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf';
  if (value === 0) return Object.is(value, -0) ? '-0' : '0';
  const p = precision === 0 ? 1 : precision, decimal = exactDecimal(value);
  let leading = decimal.digits.toString().length - 1 + decimal.exponent;
  let q = roundToExponent(decimal, leading - p + 1);
  if (q.toString().length > p) q = roundToExponent(decimal, ++leading - p + 1);
  let digits = q.toString();
  const sign = decimal.negative ? '-' : '';
  if (leading < -4 || leading >= p) {
    digits = digits.replace(/0+$/, '');
    return `${sign}${digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits}e${leading < 0 ? '-' : '+'}${String(Math.abs(leading)).padStart(2, '0')}`;
  }
  const pointAt = leading + 1;
  const text = pointAt <= 0 ? '0.' + '0'.repeat(-pointAt) + digits : pointAt >= digits.length ? digits + '0'.repeat(pointAt - digits.length) : digits.slice(0, pointAt) + '.' + digits.slice(pointAt);
  return sign + (text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text);
}
