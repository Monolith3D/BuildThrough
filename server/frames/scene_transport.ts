import fs from 'node:fs';
import {writeCappedOutput} from '../check_output.ts';
import {dumpChunks, parse} from '../storage_json.ts';
type Scene = Record<string, unknown>;
const FORMAT = 'camera-geometry-groups-v1';
const write = (file: string, cap: number, value: unknown): void => {
  writeCappedOutput(file, cap, out => dumpChunks(value, {ensureAscii: false}, out));
};
export function writeSceneTransport(file: string, cap: number, scene: Scene): void {
  const pieces: string[] = [];
  try {
    for (const [i, geometry] of (scene.geometries as unknown[]).entries()) {
      const piece = `${file}.geometry-${i}.json`;
      write(piece, cap, geometry);
      pieces.push(piece);
    }
    const {geometries: _geometries, ...metadata} = scene;
    write(file, cap, {...metadata, geometryTransport: {format: FORMAT, count: pieces.length}});
  } catch (error) {
    for (const piece of pieces) fs.rmSync(piece, {force: true});
    throw error;
  }
}
export function readSceneTransport(file: string): Scene {
  const scene = parse(fs.readFileSync(file, 'utf8')) as Scene;
  const transport = scene.geometryTransport as {format?: string; count?: number} | undefined;
  if (!transport) return scene;
  const count = transport.count;
  if (transport.format !== FORMAT || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw Error('Invalid camera geometry transport');
  const pieces = Array.from({length: count}, (_, i) => `${file}.geometry-${i}.json`);
  try {
    scene.geometries = pieces.map(piece => parse(fs.readFileSync(piece, 'utf8')));
    delete scene.geometryTransport;
    return scene;
  } finally {
    for (const piece of [...pieces, file]) fs.rmSync(piece, {force: true});
  }
}
