const KB = 1024;
const MB = 1024 * 1024;
const MB_THRESHOLD = 1024 * 100;

export function formatByteProgress(loaded: number, total: number | null, label = 'Downloading 3D assets'): string {
  if (total !== null && total > 0) {
    const shown = Math.max(0, Math.min(loaded, total));
    return total >= MB_THRESHOLD ? `${label} · ${(shown / MB).toFixed(1)} / ${(total / MB).toFixed(1)} MB` : `${label} · ${Math.round(shown / KB)} / ${Math.max(1, Math.round(total / KB))} KB`;
  }
  if (total === null && loaded > 0) return loaded >= MB_THRESHOLD ? `${label} · ${(loaded / MB).toFixed(1)} MB` : `${label} · ${Math.max(1, Math.round(loaded / KB))} KB`;
  return '';
}
