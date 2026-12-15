import fs from 'node:fs';
import path from 'node:path';
import { identity as runtimeIdentity, prefix } from '../../pipeline/builder_runtime_assets.ts';
import { sha256Bytes } from '../../pipeline/builder_bundle_files.ts';
import type { ProjectCardRecord } from '../../core/project-card-record.ts';
import { launchFrameBrowser } from '../../server/frames/browser.ts';
import { BUNDLE_BROWSER_ARGS, inPage, probe, serveFolder } from './bundle_page.ts';

export interface WantedCard {
  dataset: string;
  project: string;
  inputs: string;
  code: string
}
const VIEWPORT = { width: 1600, height: 900 }, JPEG = 'data:image/jpeg;base64,';

export async function captureCard(base: string, code: string): Promise<{ image: string; config: string; honoured: boolean }> {
  const { captureConfiguredBuildThumb } = await import(base + 'core/consumer-thumbs.js') as typeof import('../../core/consumer-thumbs.ts');
  const { cfgCode } = await import(base + 'core/util.js') as typeof import('../../core/util.ts');
  const { cfgCodeHonoured } = await import(base + 'core/config-resolve.js') as typeof import('../../core/config-resolve.ts');
  const settled = (): Promise<void> => new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => r())), 1000));
  let image = '';
  for (let tries = 0; ; tries++) {
    await settled();
    const next = captureConfiguredBuildThumb();
    if (next && next === image) break;
    if (tries > 90) throw new Error(image ? 'the project\'s picture did not settle in 90 seconds' : 'the project\'s picture rendered no geometry in 90 seconds');
    image = next;
  }
  return { image, config: cfgCode(), honoured: !code || cfgCodeHonoured(code) };
}

export async function captureCards(bundle: string, wanted: readonly WantedCard[], store: string): Promise<ProjectCardRecord[]> {
  if (!wanted.length) return [];
  const root = fs.realpathSync(bundle);
  const runtime = runtimeIdentity(root);
  const modules = runtime ? prefix(runtime) : '';
  const server = await serveFolder(root);
  const browser = await launchFrameBrowser(BUNDLE_BROWSER_ARGS);
  const records: ProjectCardRecord[] = [];
  try {
    for (const card of wanted) {
      const address = [card.project, card.code.toUpperCase(), 'configure'].filter(Boolean).join('/');
      const shot = await inPage(browser, `${server.base}builder.html#${address}`, VIEWPORT, c => probe(c, captureCard, server.base + modules, card.code));
      if (!shot.image.startsWith(JPEG)) throw new Error(`${card.dataset}: the Builder's capture returned no picture`);
      if (!shot.honoured) process.stderr.write(`card ${card.dataset}: its tree does not read the presentation build ${card.code}, so the card shows ${shot.config}, the build the Builder opened\n`);
      const image = Buffer.from(shot.image.slice(JPEG.length), 'base64');
      const folder = path.join(store, card.dataset);
      const record: ProjectCardRecord = { dataset: card.dataset, config: shot.config, inputs: card.inputs, image: sha256Bytes(image), capturedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') };
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, `${card.inputs}.jpg`), image);
      fs.writeFileSync(path.join(folder, `${card.inputs}.json`), JSON.stringify(record, null, 2) + '\n');
      records.push(record);
    }
  } finally {
    await browser.close();
    server.close();
  }
  return records;
}
