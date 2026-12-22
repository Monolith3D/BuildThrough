import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BuildMatrix } from '../core/build-lanes.js';
import type { Guide } from '../core/guide.ts';
import type { SizePlaybackDoc } from '../core/size-recipe.js';
import { readIfThere, replaceFile, writeBytes } from './files.ts';
import { publishGuide } from './publish_guide.ts';
import type { TimelineSequence } from './sequence/stage-timeline.ts';

export interface GuideSources { sequence: Buffer; manifest: Buffer | null; matrix: Buffer | null; smartObjects: Buffer | null; sizePlayback: Buffer | null }
export interface SequenceDocument { _rev?: number; dataset?: string; seq: TimelineSequence }

export const UNWRITTEN = Buffer.from('{"seq":{"steps":[],"groups":[]}}');
const MOST_KEPT = 24;
const CODE = ['publish_guide.ts', 'published_guide.ts', '../core/guide.ts', '../core/build-lanes.ts', '../core/matrix-selection-domain.ts', '../core/playback-ordering.ts', ...fs.readdirSync(path.join(import.meta.dirname, 'sequence')).sort().map(name => 'sequence/' + name)];
const sha256 = (...parts: (string | Buffer | null)[]): string => { const hash = crypto.createHash('sha256'); for (const part of parts) hash.update(part ?? 'none').update('\0'); return hash.digest('hex'); };
const read = (bytes: Buffer | null): unknown => bytes === null ? null : JSON.parse(bytes.toString('utf8'));

export function publishSources(sources: GuideSources): Guide {
  const { _rev, dataset, seq } = read(sources.sequence) as SequenceDocument, matrix = read(sources.matrix) as BuildMatrix | null;
  return publishGuide({
    sequence: seq, manifest: read(sources.manifest), matrix, descriptors: read(sources.smartObjects), playback: read(sources.sizePlayback) as SizePlaybackDoc | null,
    ...(_rev === undefined ? {} : { rev: _rev }), ...(dataset === undefined ? {} : { dataset }),
  });
}

export class GuideShelf {
  private readonly code = sha256(...CODE.map(file => fs.readFileSync(path.join(import.meta.dirname, file))));
  private readonly texts = new Map<string, string>();

  text(sources: GuideSources, folder: string): string {
    const name = sha256(this.code, sources.sequence, sources.manifest, sources.matrix, sources.smartObjects, sources.sizePlayback) + '.json', file = path.join(folder, name);
    let text = this.texts.get(name);
    if (text === undefined) {
      text = readIfThere(file);
      if (text === undefined) {
        const draft = `${file}.${process.pid}`;
        text = JSON.stringify(publishSources(sources));
        fs.mkdirSync(folder, { recursive: true });
        writeBytes(draft, Buffer.from(text));
        replaceFile(draft, file);
        const kept = fs.readdirSync(folder).filter(own => own.endsWith('.json')).map(own => path.join(folder, own)).map(own => ({ own, at: fs.statSync(own, { throwIfNoEntry: false })?.mtimeMs ?? 0 })).sort((a, b) => b.at - a.at);
        for (const { own } of kept.slice(MOST_KEPT)) fs.rmSync(own, { force: true });
      }
    }
    this.texts.delete(name);
    this.texts.set(name, text);
    if (this.texts.size > MOST_KEPT) this.texts.delete(this.texts.keys().next().value as string);
    return text;
  }
}
