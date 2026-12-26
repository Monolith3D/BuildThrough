import { staticBundleId } from './data-transport.js';
import { DEFAULT_DEPLOY_FLAGS, deploymentFlagAllowsSurface, type DeployFlags } from './phase-surface-policy.js';
import { PARTS_PAGE } from './primitives.js';
export { DEFAULT_DEPLOY_FLAGS } from './phase-surface-policy.js';

export const LOCKED_LABEL = 'Not available yet';
export const WITHHELD_PATH_TITLE = 'Assembly guide';
export const WITHHELD_PATH_NOTE = 'This build has no assembly guide';
export const UNWRITTEN_GUIDE_INTRO = 'This build is yours to look at, but it has no assembly guide.';
export const WITHHELD_PATH_INTRO = UNWRITTEN_GUIDE_INTRO + ' Open ' + PARTS_PAGE + ' for its parts list.';
export const NO_GUIDE_NOTE = 'No assembly guide yet. Open ' + PARTS_PAGE + ' for its parts and cut files.';
export const WITHHELD_PATH_BOM_INTRO = WITHHELD_PATH_INTRO;
export const WITHHELD_PATH_NO_DOWNLOAD_INTRO = UNWRITTEN_GUIDE_INTRO;
export const LOCAL_PATHS_PARAM = 'allpaths';
export const LOCAL_PATHS_KEY = 'monolith.allpaths';

declare global { var MONOLITH_DEPLOY_FLAGS: unknown; }

function overrides(): Partial<DeployFlags> {
  try {
    const raw = globalThis.MONOLITH_DEPLOY_FLAGS;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (_) {
    return {};
  }
}

export function isLocalHost(hostname: string): boolean {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1') return true;
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ip) return false;
  const a = Number(ip[1]), b = Number(ip[2]);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function isLocalReview(): boolean {
  if (staticBundleId()) return false;
  try { return typeof location !== 'undefined' && isLocalHost(location.hostname); } catch (_) { return false; }
}

export function localPathsShown(): boolean {
  if (!isLocalReview()) return false;
  try {
    const store = typeof localStorage === 'undefined' ? null : localStorage;
    const asked = new URLSearchParams(String(location.search || '')).get(LOCAL_PATHS_PARAM);
    if (asked === '1') {
      store?.removeItem(LOCAL_PATHS_KEY);
      return true;
    }
    if (asked === '0') {
      store?.setItem(LOCAL_PATHS_KEY, '0');
      return false;
    }
    return store?.getItem(LOCAL_PATHS_KEY) !== '0';
  } catch (_) { return true; }
}

export function deployFlags(): DeployFlags {
  const out: DeployFlags = { ...DEFAULT_DEPLOY_FLAGS }, set = overrides();
  for (const key of Object.keys(DEFAULT_DEPLOY_FLAGS) as Array<keyof DeployFlags>) if (typeof set[key] === 'boolean') out[key] = set[key];
  return out;
}

export const guidedSetupEnabled = (): boolean => deploymentFlagAllowsSurface('builder.guide', deployFlags());
export const deliverablesEnabled = (): boolean => deploymentFlagAllowsSurface('builder.download', deployFlags());
