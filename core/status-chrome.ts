import { THEME } from './theme.js';

interface LoadingOverlayOptions { text?:string;logo?:string }
interface ErrorBannerOptions { id?:string;prefix?:string;dismiss?:string;recover?:{ home:()=>void };tone?:'error'|'info' }
interface FatalPageOptions { title?:string }

function loadingOverlayHTML(opts:LoadingOverlayOptions = {}) {
  const text = opts.text || 'Loading the Builder…';
  const logo = opts.logo || THEME.wordmark || THEME.name;
  return '<div id="loadOverlay"><div class="lo-box"><div class="lo-logo"><span class="lockup">' + logo +
    '</span></div><div class="lo-bar"><span></span></div><div class="lo-txt">' + text + '</div></div></div>';
}

export function showLoadingOverlay(opts = {}) {
  if (typeof document === 'undefined' || !document.body) return null;
  if (document.getElementById('loadOverlay')) return document.getElementById('loadOverlay');
  const host = document.createElement('div');
  host.innerHTML = loadingOverlayHTML(opts);
  const el = host.firstElementChild;
  if(el) document.body.appendChild(el);
  return el;
}

interface ByteProgressView { text:string;fraction:number|null;label?:string }

function paintProgress(text:Element, track:Element, bar:HTMLElement|null, opts:ByteProgressView) {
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

export function updateLoadingOverlayProgress(opts:ByteProgressView):void {
  if (typeof document === 'undefined') return;
  const overlay = document.getElementById('loadOverlay');
  const text = overlay?.querySelector('.lo-txt'), track = overlay?.querySelector('.lo-bar');
  if (!text || !track) return;
  text.setAttribute('aria-live', 'polite');
  paintProgress(text, track, track.querySelector('span'), opts);
}

export function updateAssetDownloadPill(opts:ByteProgressView|null):void {
  if (typeof document === 'undefined' || !document.body) return;
  let pill = document.getElementById('assetDownloadStatus');
  if (!opts) { pill?.remove(); return; }
  if (!pill) {
    pill = document.createElement('div');
    pill.id = 'assetDownloadStatus';
    pill.className = 'asset-dl-status';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    const text = document.createElement('div'), track = document.createElement('div');
    text.className = 'lo-txt';
    track.className = 'lo-bar';
    track.appendChild(document.createElement('span'));
    pill.append(text, track);
    document.body.appendChild(pill);
  }
  const text = pill.querySelector('.lo-txt'), track = pill.querySelector('.lo-bar');
  if (text && track) paintProgress(text, track, track.querySelector('span'), opts);
}

export function showErrorBanner(msg:unknown, opts:ErrorBannerOptions = {}) {
  if (typeof document === 'undefined') return null;
  const id = opts.id || 'errBanner';
  const prefix = opts.prefix != null ? opts.prefix : 'Something went wrong: ';
  try {
    let b = document.getElementById(id);
    if (!b) {
      b = document.createElement('div');
      b.id = id;
      const t = document.createElement('div'); t.id = id + 'Msg'; t.style.flex = '1'; b.appendChild(t);
      document.body.appendChild(b);
    }
    const banner = b;
    banner.className = 'err-banner' + (opts.tone === 'info' ? ' info' : '');
    banner.setAttribute('role', opts.tone === 'info' ? 'status' : 'alert');
    banner.querySelectorAll(':scope > .err-dismiss').forEach(x => x.remove());
    const button = (label:string, run:()=>void) => {
      const x = document.createElement('button'); x.type = 'button'; x.textContent = label; x.className = 'err-dismiss';
      x.onclick = run; banner.appendChild(x); return x;
    };
    let first: HTMLButtonElement | null = null;
    if (opts.recover) {
      const home = opts.recover.home;
      first = button('Try again', () => location.reload());
      button('All projects', () => home());
    } else button(opts.dismiss || 'Dismiss', () => banner.remove());
    first?.focus();
    const message=document.getElementById(id + 'Msg');
    if(message) message.textContent = prefix + String(msg || 'unexpected error').slice(0, 200);
    return b;
  } catch (_) { return null; }
}

function fatalPageHTML(msg:string|null|undefined, opts:FatalPageOptions = {}) {
  const title = opts.title || '3D not available';
  const hint = msg || 'This interactive manual needs WebGL, which your browser or device has disabled or doesn’t support. Try a different browser, enable hardware acceleration, or update your graphics drivers.';
  return '<div class="fatal-page"><div class="fatal-page-box"><div class="fatal-page-title">' + title + '</div>' + hint + '</div></div>';
}

export function showFatalPage(msg:string|null|undefined, opts:FatalPageOptions = {}) {
  if (typeof document === 'undefined' || !document.body) return null;
  const host = document.createElement('div');
  host.innerHTML = fatalPageHTML(msg, opts);
  document.body.replaceChildren(...host.childNodes);
  return document.body.firstElementChild;
}

export function webglOK() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl')));
  } catch (_) { return false; }
}
