import { readFileSync } from 'node:fs';

const builderAppPaths=[
  './app-stage-nav.ts',
  './app-island.ts',
  './app-tracker.ts',
  './app-highlight.ts',
  './app-playback.ts',
  './app-frame-loop.ts',
  './app.ts',
];

export const builderAppSource=builderAppPaths
  .map((path)=>readFileSync(new URL(path,import.meta.url),'utf8'))
  .join('\n');
