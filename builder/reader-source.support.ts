import { readFileSync } from 'node:fs';

const readerSurfacesPaths=[
  './reader-surfaces.ts',
  './reader-deliverables.ts',
  './reader-stages.ts',
];

export const readerSurfacesSource=readerSurfacesPaths
  .map((path)=>readFileSync(new URL(path,import.meta.url),'utf8'))
  .join('\n');
