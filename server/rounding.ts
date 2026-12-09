interface Decimal { negative: boolean; digits: bigint; exponent: number }

function exactDecimal(value: number): Decimal {
  const negative = value < 0 || Object.is(value, -0);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(value));
  const bits = view.getBigUint64(0);
  const biasedExponent = Number((bits >> 52n) & 0x7ffn);
  let mantissa = bits & 0xfffffffffffffn;
  let exponent2: number;
  if (biasedExponent === 0) exponent2 = -1074;
  else {
    mantissa |= 1n << 52n;
    exponent2 = biasedExponent - 1075;
  }
  if (exponent2 >= 0) return { negative, digits: mantissa << BigInt(exponent2), exponent: 0 };
  // mantissa / 2**k == mantissa * 5**k / 10**k
  const k = -exponent2;
  return { negative, digits: mantissa * 5n ** BigInt(k), exponent: -k };
}

function roundToExponent(decimal: Decimal, target: number): bigint {
  if (decimal.exponent >= target) return decimal.digits * 10n ** BigInt(decimal.exponent - target);
  const scale = 10n ** BigInt(target - decimal.exponent);
  const quotient = decimal.digits / scale;
  const remainder = decimal.digits % scale;
  const twice = remainder * 2n;
  if (twice > scale || (twice === scale && quotient % 2n === 1n)) return quotient + 1n;
  return quotient;
}

export function toFixedHalfEven(value: number, places: number): string {
  if (Number.isNaN(value)) return 'nan';
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf';
  const decimal = exactDecimal(value);
  const quotient = roundToExponent(decimal, -places);
  let text = quotient.toString();
  if (places > 0) {
    text = text.padStart(places + 1, '0');
    text = text.slice(0, -places) + '.' + text.slice(-places);
  }
  return (decimal.negative ? '-' : '') + text;
}

export function roundHalfEven(value: number, places: number): number {
  if (!Number.isFinite(value)) return value;
  const decimal = exactDecimal(value);
  const quotient = roundToExponent(decimal, -places);
  const result = Number(`${decimal.negative ? '-' : ''}${quotient.toString()}e${-places}`);
  return result === 0 && decimal.negative ? -0 : result;
}

export function roundHalfEvenToInteger(value: number): number {
  const decimal = exactDecimal(value);
  const quotient = roundToExponent(decimal, 0);
  return Number(decimal.negative ? -quotient : quotient);
}

export function formatSignificant(value: number, precision = 6): string {
  if (Number.isNaN(value)) return 'nan';
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf';
  const p = precision === 0 ? 1 : precision;
  if (value === 0) return Object.is(value, -0) ? '-0' : '0';
  const decimal = exactDecimal(value);
  const length = decimal.digits.toString().length;
  let leading = length - 1 + decimal.exponent;
  let quotient = roundToExponent(decimal, leading - p + 1);
  if (quotient.toString().length > p) {
    leading += 1;
    quotient = roundToExponent(decimal, leading - p + 1);
  }
  let digits = quotient.toString();
  const sign = decimal.negative ? '-' : '';
  if (leading < -4 || leading >= p) {
    digits = digits.replace(/0+$/, '');
    const mantissa = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${sign}${mantissa}e${leading < 0 ? '-' : '+'}${String(Math.abs(leading)).padStart(2, '0')}`;
  }
  const pointAt = leading + 1;
  let text: string;
  if (pointAt <= 0) text = '0.' + '0'.repeat(-pointAt) + digits;
  else if (pointAt >= digits.length) text = digits + '0'.repeat(pointAt - digits.length);
  else text = digits.slice(0, pointAt) + '.' + digits.slice(pointAt);
  if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '');
  return sign + text;
}
