import zlib from 'node:zlib';

export interface Raster {
  width: number;
  height: number;
  channels: 1 | 2 | 3 | 4;
  data: Uint8Array
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PRECISION_BITS = 22;

function predict(filter: number, a: number, b: number, c: number): number {
  if (filter === 0) return 0;
  if (filter === 1) return a;
  if (filter === 2) return b;
  if (filter === 3) return (a + b) >> 1;
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(bytes: Uint8Array): Raster {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG file');
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = -1;
  let interlace = 0;
  let palette: Buffer | null = null, trns: Buffer | null = null;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= buf.length;) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8] ?? 0;
      colorType = body[9] ?? -1;
      interlace = body[12] ?? 0;
    }
    else if (type === 'PLTE') palette = body;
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
      out[x] = ((line[x] ?? 0) + predict(filter, x >= stored ? out[x - stored] ?? 0 : 0, prev[x] ?? 0, x >= stored ? prev[x - stored] ?? 0 : 0)) & 0xff;
    }
    prev = out;
  }
  if (colorType !== 3) return { width, height, channels: stored as 1 | 2 | 3 | 4, data: pixels };
  if (palette === null) throw new Error('PNG palette image without PLTE');
  const channels = trns !== null ? 4 : 3, data = new Uint8Array(width * height * channels);
  for (let i = 0; i < width * height; i++) {
    const index = pixels[i] ?? 0, base = i * channels;
    data[base] = palette[index * 3] ?? 0;
    data[base + 1] = palette[index * 3 + 1] ?? 0;
    data[base + 2] = palette[index * 3 + 2] ?? 0;
    if (trns !== null) data[base + 3] = index < trns.length ? trns[index] ?? 255 : 255;
  }
  return { width, height, channels, data };
}

function chunk(type: string, body: Buffer): Buffer {
  const out = Buffer.allocUnsafe(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  body.copy(out, 8);
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

export function encodePng(image: Raster): Buffer {
  const { width, height, channels, data } = image, stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height), zero = new Uint8Array(stride);
  let candidate = Buffer.allocUnsafe(stride), best = Buffer.allocUnsafe(stride);
  for (let y = 0; y < height; y++) {
    const line = data.subarray(y * stride, (y + 1) * stride);
    const prev = y ? data.subarray((y - 1) * stride, y * stride) : zero;
    let bestFilter = 0, bestScore = Infinity;
    for (let filter = 0; filter < 5; filter++) {
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const out = ((line[x] ?? 0) - predict(filter, x >= channels ? line[x - channels] ?? 0 : 0, prev[x] ?? 0, x >= channels ? prev[x - channels] ?? 0 : 0)) & 0xff;
        candidate[x] = out;
        score += out < 128 ? out : 256 - out;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filter;
        [best, candidate] = [candidate, best];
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
  const roundAspect = (v: number, err: (n: number) => number): number => {
    const lo = Math.floor(v), hi = Math.ceil(v);
    return Math.max(err(hi) < err(lo) ? hi : lo, 1);
  };
  const aspect = width / height;
  if (x / y >= aspect) x = roundAspect(y * aspect, n => Math.abs(aspect - n / y));
  else y = roundAspect(x / aspect, n => (n === 0 ? 0 : Math.abs(aspect - x / n)));
  return [x, y];
}

export function toRgb(image: Raster): Raster {
  if (image.channels === 3) return image;
  const n = image.width * image.height;
  const ch = image.channels;
  const data = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    const s = i * ch;
    const d = i * 3;
    const v = image.data[s] ?? 0;
    data[d] = v;
    data[d + 1] = ch >= 3 ? image.data[s + 1] ?? 0 : v;
    data[d + 2] = ch >= 3 ? image.data[s + 2] ?? 0 : v;
  }
  return { width: image.width, height: image.height, channels: 3, data };
}

function bicubic(x: number): number {
  x = Math.abs(x);
  return x < 1 ? (1.5 * x - 2.5) * x * x + 1 : x < 2 ? -0.5 * (((x - 5) * x + 8) * x - 4) : 0;
}

function precomputeCoeffs(inSize: number, in0: number, in1: number, outSize: number): { ksize: number; bounds: Int32Array; k: Int32Array } {
  const scale = (Math.fround(in1) - Math.fround(in0)) / outSize;
  const filterscale = Math.max(1, scale);
  const support = 2 * filterscale;
  const ksize = Math.ceil(support) * 2 + 1;
  const kk = new Float64Array(outSize * ksize);
  const bounds = new Int32Array(outSize * 2);
  const ss = 1 / filterscale;
  for (let xx = 0; xx < outSize; xx++) {
    const center = Math.fround(in0) + (xx + 0.5) * scale;
    const xmin = Math.max(0, Math.trunc(center - support + 0.5));
    const xmax = Math.min(inSize, Math.trunc(center + support + 0.5)) - xmin;
    let ww = 0;
    for (let x = 0; x < xmax; x++) ww += (kk[xx * ksize + x] = bicubic((x + xmin - center + 0.5) * ss));
    if (ww !== 0) for (let x = 0; x < xmax; x++) kk[xx * ksize + x] = (kk[xx * ksize + x] ?? 0) / ww;
    bounds[xx * 2] = xmin;
    bounds[xx * 2 + 1] = xmax;
  }
  const k = new Int32Array(kk.length);
  for (let i = 0; i < kk.length; i++) {
    const v = kk[i] ?? 0;
    k[i] = Math.trunc((v < 0 ? -0.5 : 0.5) + v * (1 << PRECISION_BITS));
  }
  return { ksize, bounds, k };
}

const clip8 = (value: number): number => Math.max(0, Math.min(255, Math.floor(value / (1 << PRECISION_BITS))));

function resampleBands(image: Raster, width: number, height: number, box: readonly [number, number, number, number]): Raster {
  const ch = image.channels;
  const needH = width !== image.width || box[0] !== 0 || box[2] !== width;
  const needV = height !== image.height || box[1] !== 0 || box[3] !== height;
  const horiz = precomputeCoeffs(image.width, box[0], box[2], width);
  const vert = precomputeCoeffs(image.height, box[1], box[3], height);
  const vbounds = Int32Array.from(vert.bounds), half = 1 << (PRECISION_BITS - 1);
  let current = image;
  if (needH) {
    const first = vbounds[0] ?? 0;
    const rows = (vbounds[height * 2 - 2] ?? 0) + (vbounds[height * 2 - 1] ?? 0) - first;
    for (let i = 0; i < height; i++) vbounds[i * 2] = (vbounds[i * 2] ?? 0) - first;
    const data = new Uint8Array(width * rows * ch);
    for (let yy = 0; yy < rows; yy++) {
      const src = (yy + first) * image.width;
      for (let xx = 0; xx < width; xx++) {
        const xmin = horiz.bounds[xx * 2] ?? 0;
        const xmax = horiz.bounds[xx * 2 + 1] ?? 0;
        const kb = xx * horiz.ksize;
        const dst = (yy * width + xx) * ch;
        for (let c = 0; c < ch; c++) {
          let ss = half;
          for (let x = 0; x < xmax; x++) ss += (image.data[(src + x + xmin) * ch + c] ?? 0) * (horiz.k[kb + x] ?? 0);
          data[dst + c] = clip8(ss);
        }
      }
    }
    current = { width, height: rows, channels: ch, data };
  }
  if (!needV) return current;
  const data = new Uint8Array(width * height * ch);
  for (let yy = 0; yy < height; yy++) {
    const ymin = vbounds[yy * 2] ?? 0;
    const ymax = vbounds[yy * 2 + 1] ?? 0;
    const kb = yy * vert.ksize;
    for (let xx = 0; xx < width; xx++) {
      const dst = (yy * width + xx) * ch;
      for (let c = 0; c < ch; c++) {
        let ss = half;
        for (let y = 0; y < ymax; y++) ss += (current.data[((y + ymin) * current.width + xx) * ch + c] ?? 0) * (vert.k[kb + y] ?? 0);
        data[dst + c] = clip8(ss);
      }
    }
  }
  return { width, height, channels: ch, data };
}

function scaleAlpha(image: Raster, premul: boolean): Raster {
  const ch = image.channels;
  const n = image.width * image.height;
  const data = Uint8Array.from(image.data);
  for (let i = 0; i < n; i++) {
    const base = i * ch, alpha = data[base + ch - 1] ?? 0;
    if (!premul && (alpha === 255 || alpha === 0)) continue;
    for (let c = 0; c < ch - 1; c++) {
      const v = data[base + c] ?? 0;
      if (premul) {
        const tmp = v * alpha + 128;
        data[base + c] = ((tmp >> 8) + tmp) >> 8;
      }
      else data[base + c] = Math.min(255, Math.floor((255 * v) / alpha));
    }
  }
  return { ...image, data };
}

function reduce(image: Raster, fx: number, fy: number, box: readonly [number, number, number, number]): Raster {
  const [bx0, by0, bx1, by1] = box;
  const width = Math.ceil((bx1 - bx0) / fx);
  const height = Math.ceil((by1 - by0) / fy);
  const ch = image.channels;
  const data = new Uint8Array(width * height * ch);
  for (let y = 0; y < height; y++) {
    const sy0 = by0 + y * fy, sy1 = Math.min(sy0 + fy, by1);
    for (let x = 0; x < width; x++) {
      const sx0 = bx0 + x * fx;
      const sx1 = Math.min(sx0 + fx, bx1);
      const count = (sx1 - sx0) * (sy1 - sy0);
      const dst = (y * width + x) * ch;
      for (let c = 0; c < ch; c++) {
        let sum = 0;
        for (let sy = sy0; sy < sy1; sy++) for (let sx = sx0; sx < sx1; sx++) sum += image.data[(sy * image.width + sx) * ch + c] ?? 0;
        data[dst + c] = Math.floor((sum + count / 2) / count);
      }
    }
  }
  return { width, height, channels: ch, data };
}

function resize(image: Raster, width: number, height: number): Raster {
  if (width === image.width && height === image.height) return { ...image, data: Uint8Array.from(image.data) };
  if (image.channels === 2 || image.channels === 4) {
    return scaleAlpha(resampleBands(scaleAlpha(image, true), width, height, [0, 0, image.width, image.height]), false);
  }
  let box: [number, number, number, number] = [0, 0, image.width, image.height], source = image;
  const fx = Math.trunc(image.width / width / 2) || 1, fy = Math.trunc(image.height / height / 2) || 1;
  if (fx > 1 || fy > 1) {
    const sx = image.width / width * 1.5, sy = image.height / height * 1.5;
    const safe: [number, number, number, number] = [Math.max(0, Math.trunc(-sx)), Math.max(0, Math.trunc(-sy)), Math.min(image.width, Math.ceil(image.width + sx)), Math.min(image.height, Math.ceil(image.height + sy))];
    source = reduce(image, fx, fy, safe);
    box = [(box[0] - safe[0]) / fx, (box[1] - safe[1]) / fy, (box[2] - safe[0]) / fx, (box[3] - safe[1]) / fy];
  }
  return resampleBands(source, width, height, box);
}

export function thumbnail(image: Raster, maxWidth: number, maxHeight: number): Raster {
  const size = thumbnailSize(image.width, image.height, maxWidth, maxHeight);
  return size === null ? image : resize(image, size[0], size[1]);
}
