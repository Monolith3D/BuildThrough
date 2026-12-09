import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parseCatalogue, type CatalogueSnapshot } from '../core/catalogue.ts';

export const MAX_CATALOGUE_BYTES = 8 * 1024 * 1024;
export interface PublishedCatalogue { snapshot: CatalogueSnapshot; json: string; etag: string }
export class CatalogueConflict extends Error {}
function publication(value: unknown): PublishedCatalogue {
  const snapshot = parseCatalogue(value);
  const json = JSON.stringify(snapshot);
  if (Buffer.byteLength(json) > MAX_CATALOGUE_BYTES) throw new Error('Catalogue exceeds size limit');
  return { snapshot, json, etag: '"' + createHash('sha256').update(json).digest('hex') + '"' };
}
export class CatalogueStore {
  private lastGood: PublishedCatalogue | null = null;
  readonly filename: string;
  constructor(filename: string) { this.filename = filename; }
  read(): PublishedCatalogue | null {
    for (const filename of [this.filename, this.filename + '.last-good']) {
      if (filename !== this.filename && this.lastGood) return this.lastGood;
      try {
        if (fs.statSync(filename).size > MAX_CATALOGUE_BYTES) continue;
        this.lastGood = publication(JSON.parse(fs.readFileSync(filename, 'utf8')) as unknown);
        return this.lastGood;
      } catch { }
    }
    return this.lastGood;
  }
  publish(value: unknown, expectedEtag?: string): PublishedCatalogue {
    const next = publication(value);
    fs.mkdirSync(path.dirname(this.filename), { recursive: true });
    const lock = this.filename + '.lock';
    let descriptor: number;
    try { descriptor = fs.openSync(lock, 'wx'); } catch { throw new CatalogueConflict('Another catalogue publication is in progress'); }
    try {
      const current = this.read();
      if (current?.snapshot.records.length && !next.snapshot.records.length) throw new Error('Refusing to replace a populated catalogue with an empty import');
      if (expectedEtag !== undefined && expectedEtag !== (current?.etag ?? '*')) throw new CatalogueConflict('Catalogue changed since review');
      this.atomicWrite(this.filename + '.last-good', current?.json ?? next.json);
      this.atomicWrite(this.filename, next.json);
      this.lastGood = next;
      return next;
    } finally {
      fs.closeSync(descriptor);
      fs.unlinkSync(lock);
    }
  }
  private atomicWrite(filename: string, content: string): void {
    const temp = filename + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(temp, filename);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
  }
}

let configured: CatalogueStore | undefined;
export function configuredCatalogueStore(): CatalogueStore | null {
  const filename = process.env.MONOLITH_CATALOGUE_PATH;
  if (!filename) return null;
  if (!path.isAbsolute(filename)) throw new Error('MONOLITH_CATALOGUE_PATH must be absolute');
  if (configured?.filename !== filename) configured = new CatalogueStore(filename);
  return configured;
}
