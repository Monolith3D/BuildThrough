export const DRAG_SLOP_PX = 6;
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_PX = 24;

interface GesturePointerEvent {
  target?: unknown;
  pointerId?: number;
  pointerType?: string;
  clientX?: number;
  clientY?: number;
  offsetX?: number;
  offsetY?: number
}
interface ListenerHost {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void
}
interface ViewportResetGestureOptions {
  surface: (ListenerHost & object) | null | undefined;
  viewport: unknown;
  reset: () => void;
  now?: () => number;
  selection?: () => { isCollapsed?: boolean; anchorNode?: unknown; toString(): string } | null;
}

const onScrollbar = (e: GesturePointerEvent): boolean => {
  const t = e.target as { clientWidth?: unknown; clientHeight?: unknown } | null;
  return !!t && typeof t.clientWidth === 'number' && typeof t.clientHeight === 'number' && ((typeof e.offsetX === 'number' ? e.offsetX : 0) > t.clientWidth || (typeof e.offsetY === 'number' ? e.offsetY : 0) > t.clientHeight);
};

export function installViewportResetGesture(opts: ViewportResetGestureOptions): (() => void) | null {
  const surface = opts?.surface, reset = opts?.reset;
  if (!surface || typeof surface.addEventListener !== 'function' || typeof reset !== 'function') return null;
  const viewport = opts.viewport, now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const readSelection = typeof opts.selection === 'function' ? opts.selection : () => typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null;
  const onTarget = (t: unknown) => !!t && (t === viewport || t === surface);
  let downX = 0;
  let downY = 0;
  let downId: number | null = null;
  let downOnViewport = false;
  let travelled = false;
  let lastGestureTravelled = false;
  let lastGestureOnViewport = false;
  let lastTapAt = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  const handlers: [string, (event: Event) => void][] = [
    ['pointerdown', event => {
      const e = event as GesturePointerEvent;
      downId = typeof e.pointerId === 'number' ? e.pointerId : null;
      downX = typeof e.clientX === 'number' ? e.clientX : 0;
      downY = typeof e.clientY === 'number' ? e.clientY : 0;
      travelled = false;
      downOnViewport = onTarget(e.target);
    }],
    ['pointermove', event => {
      const e = event as GesturePointerEvent;
      if (travelled || downId === null || (typeof e.pointerId === 'number' && e.pointerId !== downId)) return;
      if (Math.hypot((typeof e.clientX === 'number' ? e.clientX : downX) - downX, (typeof e.clientY === 'number' ? e.clientY : downY) - downY) > DRAG_SLOP_PX) travelled = true;
    }],
    ['pointerup', event => {
      const e = event as GesturePointerEvent;
      const x = typeof e.clientX === 'number' ? e.clientX : downX, y = typeof e.clientY === 'number' ? e.clientY : downY;
      const moved = travelled || Math.hypot(x - downX, y - downY) > DRAG_SLOP_PX;
      const hit = downOnViewport && onTarget(e.target);
      lastGestureTravelled = moved;
      lastGestureOnViewport = hit;
      travelled = false;
      downId = null;
      if (e.pointerType !== 'touch') return;
      if (moved || !hit || onScrollbar(e)) {
        lastTapAt = 0;
        return;
      }
      const at = now();
      if (lastTapAt && at - lastTapAt <= DOUBLE_TAP_MS && Math.hypot(x - lastTapX, y - lastTapY) <= DOUBLE_TAP_PX) {
        lastTapAt = 0;
        reset();
        return;
      }
      lastTapAt = at;
      lastTapX = x;
      lastTapY = y;
    }],
    ['pointercancel', () => {
      travelled = false;
      downId = null;
      lastTapAt = 0;
    }],
    ['dblclick', event => {
      const e = event as GesturePointerEvent;
      if (lastGestureTravelled || !lastGestureOnViewport || !onTarget(e.target) || onScrollbar(e)) return;
      const sel = readSelection();
      const host = e.target as { contains?: (node: never) => boolean } | null;
      if (sel && sel.isCollapsed === false && String(sel).length && host && typeof host.contains === 'function' && sel.anchorNode && host.contains(sel.anchorNode as never)) return;
      reset();
    }],
  ];
  handlers.forEach(([t, fn]) => surface.addEventListener(t, fn));
  return () => handlers.forEach(([t, fn]) => surface.removeEventListener(t, fn));
}
