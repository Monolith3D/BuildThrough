import { fetchApiOrStaticDoc } from './doc-loader.ts';
import { GUIDE_FORMAT, type Guide } from './guide.ts';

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
