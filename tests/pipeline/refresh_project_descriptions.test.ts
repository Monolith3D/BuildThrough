// The description refresh with GitHub answered from fixtures: nothing here reaches the network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import * as tool from '../../pipeline/refresh_project_descriptions.ts';

const savedHooks = { ...tool.refreshHooks };
const savedConfig = { ...tool.refreshConfig };

afterEach(() => {
  Object.assign(tool.refreshHooks, savedHooks);
  Object.assign(tool.refreshConfig, savedConfig);
});

function answer(fixtures: Record<string, unknown>): void {
  tool.refreshHooks.fetchJson = async (url: string) => {
    if (!(url in fixtures)) throw new tool.UrlError('no fixture');
    const value = fixtures[url];
    if (typeof value === 'number') throw new tool.HttpError(value);
    return value;
  };
}

const license = (text: string): { content: string } => ({ content: Buffer.from(text, 'utf8').toString('base64').replace(/(.{60})/g, '$1\n') });

test('a description is one trimmed line', async () => {
  answer({ [tool.API + 'o/r']: { description: '  two\n  lines\tof text ' } });
  assert.equal(await tool.fetchDescription('o/r'), 'two lines of text');
});

test('a description over the tile limit is refused', async () => {
  answer({ [tool.API + 'o/r']: { description: 'x'.repeat(201) } });
  await assert.rejects(tool.fetchDescription('o/r'), (error: unknown) => error instanceof tool.SystemExit && error.message.startsWith('o/r: description is 201 characters'));
});

test('the licence short name comes from the text\'s first line', async () => {
  answer({ [tool.API + 'o/r/license']: license('\n\n  Attribution-ShareAlike 4.0 International \n\nmore') });
  assert.equal(await tool.fetchLicense('o/r'), 'CC BY-SA 4.0');
  answer({ [tool.API + 'o/r/license']: license('GNU GENERAL PUBLIC LICENSE\n') });
  await assert.rejects(tool.fetchLicense('o/r'), (error: unknown) => error instanceof tool.SystemExit && error.message === 'o/r: unknown licence first line "GNU GENERAL PUBLIC LICENSE" - add it to LICENSE_NAMES');
});

test('--apply writes the registry and a status error stops the run', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-descriptions-'));
  try {
    fs.mkdirSync(path.join(root, 'core'));
    const registry = path.join(root, 'core', 'datasets.registry.json');
    fs.writeFileSync(registry, JSON.stringify({ schemaVersion: 3, datasets: { demo: { manifest: 'variants/projects/demo/manifest.json', base: 'variants/projects/demo', lib: 'variants/projects/demo/shared.glb', appearances: 'variants/projects/demo/appearances.json', derivedDir: 'variants/projects/demo/derived', repo: 'o/demo' } } }, null, 2) + '\n');
    tool.refreshConfig.ROOT = root;
    tool.refreshConfig.REGISTRY = registry;
    answer({ [tool.API + 'o/demo']: 404 });
    assert.equal(await tool.main([]), 1);
    answer({ [tool.API + 'o/demo']: { description: 'Demo project.' }, [tool.API + 'o/demo/license']: license('MIT License\n') });
    assert.equal(await tool.main(['--apply']), 0);
    const written = JSON.parse(fs.readFileSync(registry, 'utf8')) as { datasets: Record<string, Record<string, unknown>> };
    assert.equal(written.datasets.demo?.description, 'Demo project.');
    assert.equal(written.datasets.demo?.repoLicense, 'MIT');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
