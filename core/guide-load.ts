import { fetchApiOrStaticDoc } from './doc-loader.js';
import { GUIDE_FORMAT, readList, type Guide } from './guide.js';

export async function fetchGuide(dataset: string): Promise<{ guide: Guide | null; failure: string; staticFallback: boolean }> {
  const { doc, failure, source } = await fetchApiOrStaticDoc({
    apiUrl: '/load-sequence?dataset=' + encodeURIComponent(dataset) + '&surface=builder',
    staticPath: dataset ? 'variants/_sequence/' + encodeURIComponent(dataset) + '.json' : null,
    apiLabel: 'load-sequence', staticLabel: 'guide file', apiFallbackError: 'load-sequence failed',
    captureIdentity: true, acceptStatic: Boolean, clearFailureOnStatic: true
  });
  const guide = doc as Guide | null, known = guide?.format === GUIDE_FORMAT;
  return { guide: known ? guide : null, failure: failure || (guide && !known ? 'unknown guide format' : ''), staticFallback: source === 'static' };
}

export const publishedParts = (guide: Guide, list: number): string[] => readList(guide.lists[list] ?? []).flatMap(at => { const part = guide.parts[at]; return part === undefined ? [] : typeof part === 'string' ? part : part[0]; });
