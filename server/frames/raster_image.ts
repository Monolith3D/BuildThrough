import zlib from 'node:zlib';

export interface Raster {
  width: number;
  height: number;
  channels: 1 | 2 | 3 | 4;
  data: Uint8Array;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function decodePng(bytes: Uint8Array): Raster {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG file');
  let width = 0, height = 0, depth = 0, colorType = -1, interlace = 0;
  let palette: Buffer | null = null, trns: Buffer | null = null;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= buf.length;) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      depth = body[8] ?? 0; colorType = body[9] ?? -1; interlace = body[12] ?? 0;
    } else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (depth !== 8 || interlace !== 0) throw new Error(`unsupported PNG (bit depth ${depth}, interlace ${interlace}): 8-bit non-interlaced only`);
  const stored = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType];
  if (stored === undefined) throw new Error(`unsupported PNG colour type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * stored;
  const pixels = new Uint8Array(stride * height);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= stored ? out[x - stored] ?? 0 : 0;
      const b = prev[x] ?? 0;
      const c = x >= stored ? prev[x - stored] ?? 0 : 0;
      const v = line[x] ?? 0;
      out[x] = (filter === 0 ? v : filter === 1 ? v + a : filter === 2 ? v + b : filter === 3 ? v + ((a + b) >> 1) : v + paeth(a, b, c)) & 0xff;
    }
    prev = out;
  }
  if (colorType !== 3) return { width, height, channels: stored as 1 | 2 | 3 | 4, data: pixels };
  if (palette === null) throw new Error('PNG palette image without PLTE');
  const channels = trns !== null ? 4 : 3;
  const data = new Uint8Array(width * height * channels);
  for (let i = 0; i < width * height; i++) {
    const index = pixels[i] ?? 0;
    data[i * channels] = palette[index * 3] ?? 0;
    data[i * channels + 1] = palette[index * 3 + 1] ?? 0;
    data[i * channels + 2] = palette[index * 3 + 2] ?? 0;
    if (channels === 4) data[i * 4 + 3] = trns !== null && index < trns.length ? trns[index] ?? 255 : 255;
  }
  return { width, height, channels, data };
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(parts: Buffer[]): number {
  let c = -1;
  for (const part of parts) for (const byte of part) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32([head.subarray(4), body]), 0);
  return Buffer.concat([head, body, crc]);
}

export function encodePng(image: Raster): Buffer {
  const { width, height, channels, data } = image;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  const zero = new Uint8Array(stride);
  const candidate = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const line = data.subarray(y * stride, (y + 1) * stride);
    const prev = y ? data.subarray((y - 1) * stride, y * stride) : zero;
    let bestFilter = 0, bestScore = Infinity;
    let best = Buffer.alloc(stride);
    for (let filter = 0; filter < 5; filter++) {
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= channels ? line[x - channels] ?? 0 : 0;
        const b = prev[x] ?? 0;
        const c = x >= channels ? prev[x - channels] ?? 0 : 0;
        const v = line[x] ?? 0;
        const out = (filter === 0 ? v : filter === 1 ? v - a : filter === 2 ? v - b : filter === 3 ? v - ((a + b) >> 1) : v - paeth(a, b, c)) & 0xff;
        candidate[x] = out;
        score += out < 128 ? out : 256 - out;
      }
      if (score < bestScore) {
        bestScore = score; bestFilter = filter; best = Buffer.from(candidate);
      }
    }
    raw[y * (stride + 1)] = bestFilter;
    best.copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = ({ 1: 0, 2: 4, 3: 2, 4: 6 } as const)[channels];
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

export function thumbnailSize(width: number, height: number, maxWidth: number, maxHeight: number): [number, number] | null {
  let x = Math.floor(maxWidth), y = Math.floor(maxHeight);
  if (x >= width && y >= height) return null;
  const roundAspect = (value: number, key: (n: number) => number): number => {
    const lo = Math.floor(value), hi = Math.ceil(value);
    return Math.max(key(hi) < key(lo) ? hi : lo, 1);
  };
  const aspect = width / height;
  if (x / y >= aspect) x = roundAspect(y * aspect, n => Math.abs(aspect - n / y));
  else y = roundAspect(x / aspect, n => (n === 0 ? 0 : Math.abs(aspect - x / n)));
  return [x, y];
}

export function toRgb(image: Raster): Raster {
  if (image.channels === 3) return image;
  const n = image.width * image.height, ch = image.channels;
  const data = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    if (ch >= 3) {
      data[i * 3] = image.data[i * ch] ?? 0; data[i * 3 + 1] = image.data[i * ch + 1] ?? 0; data[i * 3 + 2] = image.data[i * ch + 2] ?? 0;
    } else {
      const v = image.data[i * ch] ?? 0;
      data[i * 3] = v; data[i * 3 + 1] = v; data[i * 3 + 2] = v;
    }
  }
  return { width: image.width, height: image.height, channels: 3, data };
}

const PRECISION_BITS = 32 - 8 - 2;

function bicubic(x: number): number {
  const a = -0.5;
  if (x < 0) x = -x;
  if (x < 1) return ((a + 2) * x - (a + 3)) * x * x + 1;
  if (x < 2) return (((x - 5) * x + 8) * x - 4) * a;
  return 0;
}

interface Coeffs { ksize: number; bounds: Int32Array; kk: Float64Array }

function precomputeCoeffs(inSize: number, in0: number, in1: number, outSize: number): Coeffs {
  const scale = (Math.fround(in1) - Math.fround(in0)) / outSize;
  const filterscale = scale < 1 ? 1 : scale;
  const support = 2 * filterscale;
  const ksize = Math.ceil(support) * 2 + 1;
  const kk = new Float64Array(outSize * ksize);
  const bounds = new Int32Array(outSize * 2);
  for (let xx = 0; xx < outSize; xx++) {
    const center = Math.fround(in0) + (xx + 0.5) * scale;
    let ww = 0;
    const ss = 1 / filterscale;
    let xmin = Math.trunc(center - support + 0.5);
    if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(center + support + 0.5);
    if (xmax > inSize) xmax = inSize;
    xmax -= xmin;
    for (let x = 0; x < xmax; x++) {
      const w = bicubic((x + xmin - center + 0.5) * ss);
      kk[xx * ksize + x] = w;
      ww += w;
    }
    for (let x = 0; x < xmax; x++) if (ww !== 0) kk[xx * ksize + x] = (kk[xx * ksize + x] ?? 0) / ww;
    bounds[xx * 2] = xmin;
    bounds[xx * 2 + 1] = xmax;
  }
  return { ksize, bounds, kk };
}

function normalizeCoeffs(kk: Float64Array): Int32Array {
  const out = new Int32Array(kk.length);
  for (let i = 0; i < kk.length; i++) {
    const v = kk[i] ?? 0;
    out[i] = v < 0 ? Math.trunc(-0.5 + v * (1 << PRECISION_BITS)) : Math.trunc(0.5 + v * (1 << PRECISION_BITS));
  }
  return out;
}

function clip8(value: number): number {
  const v = Math.floor(value / (1 << PRECISION_BITS));
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function resampleBands(image: Raster, width: number, height: number, box: readonly [number, number, number, number]): Raster {
  const ch = image.channels;
  const needH = width !== image.width || box[0] !== 0 || box[2] !== width;
  const needV = height !== image.height || box[1] !== 0 || box[3] !== height;
  const horiz = precomputeCoeffs(image.width, box[0], box[2], width);
  const vert = precomputeCoeffs(image.height, box[1], box[3], height);
  let current = image;
  const vbounds = Int32Array.from(vert.bounds);
  if (needH) {
    const first = vbounds[0] ?? 0;
    const last = (vbounds[height * 2 - 2] ?? 0) + (vbounds[height * 2 - 1] ?? 0);
    for (let i = 0; i < height; i++) vbounds[i * 2] = (vbounds[i * 2] ?? 0) - first;
    const k = normalizeCoeffs(horiz.kk);
    const rows = last - first;
    const data = new Uint8Array(width * rows * ch);
    for (let yy = 0; yy < rows; yy++) {
      const src = (yy + first) * image.width;
      for (let xx = 0; xx < width; xx++) {
        const xmin = horiz.bounds[xx * 2] ?? 0, xmax = horiz.bounds[xx * 2 + 1] ?? 0;
        for (let c = 0; c < ch; c++) {
          let ss = 1 << (PRECISION_BITS - 1);
          for (let x = 0; x < xmax; x++) ss += (image.data[(src + x + xmin) * ch + c] ?? 0) * (k[xx * horiz.ksize + x] ?? 0);
          data[(yy * width + xx) * ch + c] = clip8(ss);
        }
      }
    }
    current = { width, height: rows, channels: ch, data };
  }
  if (!needV) return current;
  const k = normalizeCoeffs(vert.kk);
  const data = new Uint8Array(width * height * ch);
  for (let yy = 0; yy < height; yy++) {
    const ymin = vbounds[yy * 2] ?? 0, ymax = vbounds[yy * 2 + 1] ?? 0;
    for (let xx = 0; xx < width; xx++) {
      for (let c = 0; c < ch; c++) {
        let ss = 1 << (PRECISION_BITS - 1);
        for (let y = 0; y < ymax; y++) ss += (current.data[((y + ymin) * current.width + xx) * ch + c] ?? 0) * (k[yy * vert.ksize + y] ?? 0);
        data[(yy * width + xx) * ch + c] = clip8(ss);
      }
    }
  }
  return { width, height, channels: ch, data };
}

function muldiv255(a: number, b: number): number {
  const tmp = a * b + 128;
  return ((tmp >> 8) + tmp) >> 8;
}

function premultiply(image: Raster): Raster {
  const ch = image.channels, n = image.width * image.height, data = Uint8Array.from(image.data);
  for (let i = 0; i < n; i++) {
    const alpha = data[i * ch + ch - 1] ?? 0;
    for (let c = 0; c < ch - 1; c++) data[i * ch + c] = muldiv255(data[i * ch + c] ?? 0, alpha);
  }
  return { ...image, data };
}

function unpremultiply(image: Raster): Raster {
  const ch = image.channels, n = image.width * image.height, data = Uint8Array.from(image.data);
  for (let i = 0; i < n; i++) {
    const alpha = data[i * ch + ch - 1] ?? 0;
    if (alpha === 255 || alpha === 0) continue;
    for (let c = 0; c < ch - 1; c++) data[i * ch + c] = Math.min(255, Math.floor((255 * (data[i * ch + c] ?? 0)) / alpha));
  }
  return { ...image, data };
}

function reduce(image: Raster, fx: number, fy: number, box: readonly [number, number, number, number]): Raster {
  const [bx0, by0, bx1, by1] = box;
  const width = Math.ceil((bx1 - bx0) / fx), height = Math.ceil((by1 - by0) / fy), ch = image.channels;
  const data = new Uint8Array(width * height * ch);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx0 = bx0 + x * fx, sy0 = by0 + y * fy;
      const sx1 = Math.min(sx0 + fx, bx1), sy1 = Math.min(sy0 + fy, by1);
      const count = (sx1 - sx0) * (sy1 - sy0);
      for (let c = 0; c < ch; c++) {
        let sum = 0;
        for (let sy = sy0; sy < sy1; sy++) for (let sx = sx0; sx < sx1; sx++) sum += image.data[(sy * image.width + sx) * ch + c] ?? 0;
        data[(y * width + x) * ch + c] = Math.floor((sum + count / 2) / count);
      }
    }
  }
  return { width, height, channels: ch, data };
}

function resize(image: Raster, width: number, height: number): Raster {
  if (width === image.width && height === image.height) return { ...image, data: Uint8Array.from(image.data) };
  if (image.channels === 2 || image.channels === 4) {
    return unpremultiply(resampleBands(premultiply(image), width, height, [0, 0, image.width, image.height]));
  }
  return resizeBands(image, width, height);
}

function resizeBands(image: Raster, width: number, height: number): Raster {
  let box: [number, number, number, number] = [0, 0, image.width, image.height];
  let source = image;
  const fx = Math.trunc(image.width / width / 2) || 1;
  const fy = Math.trunc(image.height / height / 2) || 1;
  if (fx > 1 || fy > 1) {
    const support = 2 - 0.5;
    const sx = image.width / width * support, sy = image.height / height * support;
    const safe: [number, number, number, number] = [Math.max(0, Math.trunc(0 - sx)), Math.max(0, Math.trunc(0 - sy)),
      Math.min(image.width, Math.ceil(image.width + sx)), Math.min(image.height, Math.ceil(image.height + sy))];
    source = reduce(image, fx, fy, safe);
    box = [(box[0] - safe[0]) / fx, (box[1] - safe[1]) / fy, (box[2] - safe[0]) / fx, (box[3] - safe[1]) / fy];
  }
  return resampleBands(source, width, height, box);
}

export function thumbnail(image: Raster, maxWidth: number, maxHeight: number): Raster {
  const size = thumbnailSize(image.width, image.height, maxWidth, maxHeight);
  if (size === null) return image;
  return resize(image, size[0], size[1]);
}
