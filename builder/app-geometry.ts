import { geometryArrived } from '../core/boot.js';
import { likelyShapes, loadShapes, missingShapes, takeArrivals, type ShapesFor } from '../core/build-geometry.js';
import { partnerOf } from '../core/build-projects.js';
import { inGuideOf } from '../core/guest-guide.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { updateAssetDownloadPill } from '../core/status-chrome.js';

const PILL_AFTER_MS = 250;
let turn = 0, quiet = 0;

const settle = (): void => { if (takeArrivals()) geometryArrived(); };

export function whenDrawable(run: () => void, failed: (error: unknown) => void, use: ShapesFor): boolean {
  const mine = ++turn, files = missingShapes(use);
  updateAssetDownloadPill(null);
  if (!files.length) {
    settle();
    run();
    return true;
  }
  quiet++;
  let shown: Parameters<typeof updateAssetDownloadPill>[0] = null, late = false;
  const paint = (): void => { if (late && mine === turn && shown) updateAssetDownloadPill(shown); };
  const timer = setTimeout(() => { late = true; paint(); }, PILL_AFTER_MS);
  loadShapes(files, progress => { shown = progress; paint(); }).then(() => {
    if (mine !== turn) return;
    updateAssetDownloadPill(null);
    settle();
    run();
  }).catch((error: unknown) => {
    if (mine !== turn) return;
    updateAssetDownloadPill(null);
    failed(error);
  }).finally(() => { clearTimeout(timer); });
  return false;
}

export function stopWaiting(): void {
  turn++;
  updateAssetDownloadPill(null);
}

export function thumbsDrawable(redraw?: () => void, failed?: () => void): boolean {
  const files = missingShapes('guide');
  if (files.length) loadShapes(files, () => {}).then(() => { settle(); redraw?.(); }, (error: unknown) => {
    console.warn('The stage pictures wait for a model that did not load', error);
    failed?.();
  });
  else settle();
  return !files.length;
}

export async function shapesBeside(project: string): Promise<void> {
  await partnerOf(project)?.borrow?.();
  const files = inGuideOf(project, () => missingShapes('guide')) ?? [];
  if (files.length) await loadShapes(files, () => {});
  settle();
}

interface Connection { saveData?: boolean; effectiveType?: string; type?: string }
const spareConnection = (): boolean => {
  const link = (navigator as { connection?: Connection }).connection;
  return !!link && !link.saveData && link.effectiveType === '4g' && link.type !== 'cellular';
};
const idle = (): Promise<void> => new Promise(resolve => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => { resolve(); }, { timeout: 2000 }); else setTimeout(resolve, 200);
});

export async function loadLikely(): Promise<void> {
  const mine = ++quiet, wanted = (): boolean => spareConnection() && mine === quiet && !SURFACES_STATE.builderPreview;
  if (!wanted()) return;
  await idle();
  try {
    for (const files of likelyShapes()) {
      for (const file of files) {
        if (!wanted()) return;
        await file.load();
        await idle();
      }
      if (!wanted()) return;
      await idle();
    }
  } catch (error) { console.warn('A next choice was not loaded ahead', error); }
}
