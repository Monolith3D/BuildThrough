import { compareCodePoints, isObject } from '../server/json_value.ts';
import { deepCopy } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;

export const VERSION = 1;
const PUBLIC_FIELDS = ['geometryRoles', 'geometryMeta', 'geometryAppearances', 'phases'];

export function projectDownloads(document: unknown, base: string): string[] {
  if (!isObject(document) || !isObject(document.geometryMeta)) return [];
  const prefix = base + 'downloads/';
  const urls = Object.values(document.geometryMeta).flatMap(meta => isObject(meta) && Array.isArray(meta.links)
    ? meta.links.flatMap(link => isObject(link) && typeof link.url === 'string' ? [link.url] : [])
    : []);
  return [...new Set(urls.filter(url => url.startsWith(prefix)
    && /^[a-z0-9][a-z0-9_.-]*\.(?:dxf|jpe?g|pdf|png|step|stl|txt|zip)$/i.test(url.slice(prefix.length))))].sort(compareCodePoints);
}

export function unsafeProjectJpeg(bytes: Buffer): boolean {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return true;
  let inScan = false;
  let sawScan = false;
  for (let at = 2; at < bytes.length;) {
    if (inScan) at = bytes.indexOf(0xff, at);
    if (at < 0 || bytes[at] !== 0xff) return true;
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (marker === undefined) return true;
    if (inScan && (marker === 0 || (marker >= 0xd0 && marker <= 0xd7))) continue;
    if (marker === 0xd9) return !sawScan || at !== bytes.length;
    if (marker === 0 || (marker >= 0xd0 && marker <= 0xd8)
      || marker === 0xfe || at + 2 > bytes.length) return true;
    const length = bytes.readUInt16BE(at);
    const end = at + length;
    if (length < 2 || end > bytes.length) return true;
    if (marker >= 0xe0 && marker <= 0xef) {
      const payload = bytes.subarray(at + 2, end);
      const label = payload.toString('latin1', 0, 12);
      const jfif = marker === 0xe0 && length === 16 && label.startsWith('JFIF\0')
        && payload[12] === 0 && payload[13] === 0;
      const icc = marker === 0xe2 && label === 'ICC_PROFILE\0';
      const adobe = marker === 0xee && length === 14 && label.startsWith('Adobe');
      if (!jfif && !icc && !adobe) return true;
    }
    inScan = marker === 0xda;
    sawScan ||= inScan;
    at = end;
  }
  return true;
}

function sourceRevision(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

export function projectAuthoredDoc(authored: unknown, dataset = ''): Dict {
  const source = isObject(authored) ? authored : {};
  const document: Dict = { version: VERSION, dataset: String(dataset || ''), sourceRevision: sourceRevision(source._rev) };
  for (const field of PUBLIC_FIELDS) {
    const value = source[field];
    document[field] = isObject(value) ? deepCopy(value) : {};
  }
  return document;
}
