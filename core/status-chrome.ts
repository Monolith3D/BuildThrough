import { THEME } from './theme.js';

interface ByteProgressView { text: string; fraction: number | null; label?: string }

export function showLoadingOverlay(opts: { text?: string; logo?: string } = {}) {
  if (typeof document === 'undefined' || !document.body) return null;
  const existing = document.getElementById('loadOverlay');
  if (existing) return existing;
  const host = document.createElement('div');
  host.innerHTML = `<div id="loadOverlay"><div class="lo-box"><div class="lo-logo"><span class="lockup">${opts.logo || THEME.wordmark || THEME.name}</span></div><div class="lo-bar"><span></span></div><div class="lo-txt">${opts.text || 'Loading the Builder…'}</div></div></div>`;
  const el = host.firstElementChild;
  if (el) document.body.appendChild(el);
  return el;
}

function paintProgress(text: Element, track: Element, bar: HTMLElement | null, opts: ByteProgressView) {
  text.textContent = opts.text;
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-label', opts.label || 'Asset download');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuetext', opts.text);
  if (opts.fraction !== null) {
    const pct = Math.max(0, Math.min(100, Math.round(opts.fraction * 100)));
    bar?.classList.add('counted');
    if (bar) bar.style.width = (pct > 0 ? Math.max(2, pct) : 0) + '%';
    track.setAttribute('aria-valuenow', String(pct));
  } else {
    bar?.classList.remove('counted');
    if (bar) bar.style.width = '';
    track.removeAttribute('aria-valuenow');
  }
}

export function updateLoadingOverlayProgress(opts: ByteProgressView): void {
  if (typeof document === 'undefined') return;
  const overlay = document.getElementById('loadOverlay');
  const text = overlay?.querySelector('.lo-txt');
  const track = overlay?.querySelector('.lo-bar');
  if (!text || !track) return;
  text.setAttribute('aria-live', 'polite');
  paintProgress(text, track, track.querySelector('span'), opts);
}

export function updateAssetDownloadPill(opts: ByteProgressView | null): void {
  if (typeof document === 'undefined' || !document.body) return;
  let pill = document.getElementById('assetDownloadStatus');
  if (!opts) {
    pill?.remove();
    return;
  }
  if (!pill) {
    pill = document.createElement('div');
    pill.id = 'assetDownloadStatus';
    pill.className = 'asset-dl-status';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    const t = document.createElement('div');
    t.className = 'lo-txt';
    const b = document.createElement('div');
    b.className = 'lo-bar';
    b.appendChild(document.createElement('span'));
    pill.appendChild(t);
    pill.appendChild(b);
    document.body.appendChild(pill);
  }
  const text = pill.querySelector('.lo-txt'), track = pill.querySelector('.lo-bar');
  if (text && track) paintProgress(text, track, track.querySelector('span'), opts);
}

export function showNotice(text: string | null): void {
  if (typeof document === 'undefined') return;
  let line = document.getElementById('buildNotice');
  if (!text) { line?.remove(); return; }
  if (!line) {
    line = Object.assign(document.createElement('div'), { id: 'buildNotice' });
    line.setAttribute('role', 'status');
    line.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);padding:6px 12px;border-radius:6px;background:rgba(20,20,20,0.82);color:#f2f2f2;font:13px/1.4 system-ui,sans-serif;z-index:50;pointer-events:none;max-width:70vw;text-align:center';
    document.body.appendChild(line);
  }
  line.textContent = text;
}

export function showErrorBanner(msg: unknown, opts: { id?: string; prefix?: string; dismiss?: string; recover?: { home: () => void }; tone?: 'error' | 'info' } = {}) {
  if (typeof document === 'undefined') return null;
  const id = opts.id || 'errBanner', prefix = opts.prefix ?? 'Something went wrong: ';
  try {
    let banner = document.getElementById(id);
    if (!banner) {
      banner = document.createElement('div');
      banner.id = id;
      const t = document.createElement('div');
      t.id = id + 'Msg';
      t.style.flex = '1';
      banner.appendChild(t);
      document.body.appendChild(banner);
    }
    const el = banner;
    el.className = 'err-banner' + (opts.tone === 'info' ? ' info' : '');
    el.setAttribute('role', opts.tone === 'info' ? 'status' : 'alert');
    el.querySelectorAll(':scope > .err-dismiss').forEach(x => x.remove());
    const button = (label: string, run: () => void) => {
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = label;
      x.className = 'err-dismiss';
      x.onclick = run;
      el.appendChild(x);
      return x;
    };
    if (opts.recover) {
      const home = opts.recover.home;
      button('Try again', () => location.reload()).focus();
      button('All projects', () => home());
    }
    else button(opts.dismiss || 'Dismiss', () => el.remove());
    const message = document.getElementById(id + 'Msg');
    if (message) message.textContent = prefix + String(msg || 'unexpected error').slice(0, 200);
    return banner;
  } catch (_) { return null; }
}

export function showFatalPage(msg: string | null | undefined, opts: { title?: string } = {}) {
  if (typeof document === 'undefined' || !document.body) return null;
  const host = document.createElement('div');
  host.innerHTML = `<div class="fatal-page"><div class="fatal-page-box"><div class="fatal-page-title">${opts.title || '3D not available'}</div>${msg || 'This interactive manual needs WebGL, which your browser or device has disabled or doesn’t support. Try a different browser, enable hardware acceleration, or update your graphics drivers.'}</div></div>`;
  document.body.replaceChildren(...host.childNodes);
  return document.body.firstElementChild;
}

export function webglOK() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl')));
  } catch (_) {
    return false;
  }
}
