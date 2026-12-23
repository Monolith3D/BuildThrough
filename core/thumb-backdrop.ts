type GradientStop = readonly [number, string];
const cssToken = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const tint = (name: string, alpha: number) => `rgba(${cssToken(name, '128,128,128')},${alpha})`;

function layerOf(w: number, h: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas context unavailable');
  return ctx;
}

function ellipseGradient(ctx: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number, stops: readonly GradientStop[]) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(rx, ry);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  stops.forEach(([o, c]) => g.addColorStop(o, c));
  ctx.fillStyle = g;
  ctx.fillRect(-cx / rx, -cy / ry, ctx.canvas.width / rx, ctx.canvas.height / ry);
  ctx.restore();
}

function diagLine(ctx: CanvasRenderingContext2D, dir: number, color: string, width: number, offset: number) {
  const n = 14;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  for (let i = -n * 2; i <= n * 3; i += n) {
    ctx.moveTo(i + offset, dir > 0 ? -n : n * 2);
    ctx.lineTo(i + n + offset, dir > 0 ? n * 2 : -n);
  }
  ctx.stroke();
}

function weavePattern(ctx: CanvasRenderingContext2D, glow: boolean): CanvasPattern {
  const t = layerOf(14, 14);
  const lines: [number, string, number][] = glow
    ? [[1, tint('--strand-rgb', .08), 0], [-1, tint('--strand-deep-rgb', .05), 7]]
    : [[1, 'rgba(255,255,255,.48)', 0], [1, tint('--plate-ink-rgb', .10), 7], [-1, 'rgba(255,255,255,.30)', 7], [-1, tint('--plate-ink-deep-rgb', .075), 0]];
  lines.forEach(([dir, color, off]) => diagLine(t, dir, color, 3.3, off));
  const pattern = ctx.createPattern(t.canvas, 'repeat');
  if (!pattern) throw new Error('Canvas pattern unavailable');
  return pattern;
}

function drawRotatedWeave(ctx: CanvasRenderingContext2D, w: number, h: number, pattern: CanvasPattern, alpha: number) {
  const span = Math.ceil(Math.hypot(w, h)) + 56;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(w / 2, h / 2);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = pattern;
  ctx.fillRect(-span, -span, span * 2, span * 2);
  ctx.restore();
}

let backdrop: HTMLCanvasElement | null = null;
function thumbnailBackdrop(w: number, h: number): HTMLCanvasElement {
  if (backdrop?.width === w && backdrop.height === h) return backdrop;
  const ctx = layerOf(w, h), middle = w / 2;
  const fillLinear = (y0: number, y1: number, stops: readonly GradientStop[]) => {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    stops.forEach(([o, c]) => g.addColorStop(o, c));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  };
  fillLinear(0, h, [[0, cssToken('--thumb-bg0', 'rgb(242, 242, 242)')], [.56, cssToken('--thumb-bg1', 'rgb(230, 230, 230)')], [1, cssToken('--thumb-bg2', 'rgb(210, 210, 210)')]]);
  ellipseGradient(ctx, middle, h * .02, w * .78, h * .46, [[0, 'rgba(255,255,255,.72)'], [.72, 'rgba(255,255,255,0)'], [1, 'rgba(255,255,255,0)']]);
  ellipseGradient(ctx, middle, h * .58, w * .74, h * .62, [[0, tint('--plate-shade-rgb', 0)], [.34, tint('--plate-shade-rgb', 0)], [.66, tint('--plate-shade-rgb', .13)], [1, tint('--plate-shade-rgb', .42)]]);
  ellipseGradient(ctx, middle, h * .66, w * .60, h * .42, [[0, tint('--glow-rgb', .16)], [.5, tint('--glow-edge-rgb', .05)], [1, tint('--glow-edge-rgb', 0)]]);
  drawRotatedWeave(ctx, w, h, weavePattern(ctx, false), .28);
  const lctx = layerOf(w, h);
  drawRotatedWeave(lctx, w, h, weavePattern(lctx, true), 1);
  lctx.globalCompositeOperation = 'destination-in';
  ellipseGradient(lctx, middle, h * .58, w * .68, h * .58, [[0, 'rgba(0,0,0,1)'], [.42, 'rgba(0,0,0,.55)'], [.78, 'rgba(0,0,0,0)'], [1, 'rgba(0,0,0,0)']]);
  lctx.globalCompositeOperation = 'source-over';
  ctx.save();
  ctx.globalAlpha = .42;
  ctx.drawImage(lctx.canvas, 0, 0);
  ctx.restore();
  fillLinear(h, 0, [[0, tint('--plate-shade-rgb', .34)], [.10, tint('--plate-shade-rgb', .12)], [.26, 'rgba(0,0,0,0)']]);
  return backdrop = ctx.canvas;
}

export function paintRenderOverThumbnailBackdrop(ctx: CanvasRenderingContext2D, fgCtx: CanvasRenderingContext2D, buf: Uint8Array, w: number, h: number) {
  const img = fgCtx.createImageData(w, h);
  for (let y = 0; y < h; y++) img.data.set(buf.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
  fgCtx.clearRect(0, 0, w, h);
  fgCtx.putImageData(img, 0, 0);
  ctx.drawImage(thumbnailBackdrop(w, h), 0, 0);
  ctx.drawImage(fgCtx.canvas, 0, 0);
}
