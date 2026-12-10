import { readFileSync } from 'node:fs';

const readerSurfacesPaths=[
  './reader-surfaces.ts',
  './reader-context.ts',
  './reader-deliverables.ts',
  './reader-guide.ts',
  './reader-stages.ts',
  './reader-about.ts',
  './reader-primer.ts',
  './reader-introduction.ts',
];

export const readerSurfacesSource=readerSurfacesPaths
  .map((path)=>readFileSync(new URL(path,import.meta.url),'utf8'))
  .join('\n');
