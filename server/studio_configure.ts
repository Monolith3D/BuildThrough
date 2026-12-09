import crypto from 'node:crypto';
import fs from 'node:fs';
import { BuilderContext, registerContext } from './builder_contexts.ts';
import { got, must } from './checked.ts';
import { OperationError } from './errors.ts';
import { isFile, readBytes } from './files.ts';
import { buildRequest } from '../pipeline/builder_configure_projection.ts';
import type { ConfigureResponse, ConfigureSources } from '../pipeline/builder_configure_projection.ts';

type Dict = Record<string, unknown>;
type Compiler = { buildConfigureScene: (request: unknown) => ConfigureResponse };

const ENTRY = 'server/build_configure_scene.ts';
const MAX_SCENES = 8;
const MAX_RETAINED_BYTES = 8 * 1024 * 1024;

export class ConfigureSourceChanged extends OperationError {}

function messageOf(error: unknown): string {
  return String((error as { message?: unknown } | null)?.message || error);
}

let compilerCount = 0;

export class ConfigureCompiler {
  readonly context: BuilderContext;
  generation = 0;
  staleRestarts = 0;
  lastReused: boolean | null = null;
  private readonly scenes = new Map<string, string>();
  private retainedBytes = 0;

  constructor(runtimeRoot?: string) {
    compilerCount += 1;
    this.context = new BuilderContext({
      name: compilerCount === 1 && runtimeRoot === undefined ? 'configure' : `configure${compilerCount}`,
      loadLocation: undefined,
      callLocation: undefined,
      entries: [ENTRY],
      ...(runtimeRoot === undefined ? {} : { root: runtimeRoot }),
    });
  }

  private dropScenes(): void {
    this.scenes.clear();
    this.retainedBytes = 0;
  }

  private preparing: Promise<void> | null = null;

  prepare(): Promise<void> {
    if (this.preparing === null) this.preparing = this.check().finally(() => { this.preparing = null; });
    return this.preparing;
  }

  private async check(): Promise<void> {
    if (!this.context.loaded) {
      await this.context.ready();
      this.generation += 1;
      this.dropScenes();
    } else if (await this.context.refresh()) {
      this.generation += 1;
      this.staleRestarts += 1;
      this.dropScenes();
    }
  }

  loadedModules(): string[] {
    return this.context.loadedFiles();
  }

  async project(sources: ConfigureSources): Promise<Dict> {
    await this.prepare();
    return this.projectPrepared(sources);
  }

  projectPrepared(sources: ConfigureSources): Dict {
    const line = JSON.stringify(buildRequest('project', sources));
    const key = crypto.createHash('sha256').update(line, 'utf8').digest('hex');
    const cached = this.scenes.get(key);
    if (cached !== undefined) {
      this.scenes.delete(key);
      this.scenes.set(key, cached);
      this.lastReused = true;
      return (JSON.parse(cached) as { doc: Dict }).doc;
    }
    this.lastReused = false;
    let response: ConfigureResponse;
    try {
      response = this.context.call(() => this.context.module<Compiler>(ENTRY).buildConfigureScene(JSON.parse(line)));
    } catch (error) {
      throw new OperationError(messageOf(error));
    }
    const encoded = JSON.stringify(response);
    const bytes = Buffer.byteLength(encoded);
    if (bytes <= MAX_RETAINED_BYTES) {
      while (this.scenes.size >= MAX_SCENES || this.retainedBytes + bytes > MAX_RETAINED_BYTES) {
        const oldest = must(this.scenes.keys().next().value, 'the oldest retained scene');
        this.retainedBytes -= Buffer.byteLength(got(this.scenes, oldest));
        this.scenes.delete(oldest);
      }
      this.scenes.set(key, encoded);
      this.retainedBytes += bytes;
    }
    const envelope = JSON.parse(encoded) as { doc?: unknown };
    if (typeof envelope.doc !== 'object' || envelope.doc === null || Array.isArray(envelope.doc)) {
      throw new OperationError('Configure compiler returned no scene');
    }
    return envelope.doc as Dict;
  }

  close(): void {
    this.context.close();
    this.dropScenes();
  }
}

let COMPILER: ConfigureCompiler | null = null;

export function sharedCompiler(): ConfigureCompiler {
  if (COMPILER === null) {
    COMPILER = new ConfigureCompiler();
    registerContext(COMPILER.context);
  }
  return COMPILER;
}

export function closeCompilers(): void {
  COMPILER?.close();
}

export interface LoadSceneOptions {
  dataset: string;
  sequenceDataset: string;
  sequencePath: string;
  matrixPath: string | null;
  manifestPath: string;
}

let afterProjection: (() => void) | null = null;

export function setAfterProjectionHook(hook: (() => void) | null): void {
  afterProjection = hook;
}

export async function loadScene(options: LoadSceneOptions): Promise<Dict | null> {
  if (!isFile(options.sequencePath)) return null;
  const paths: [string, string | null][] = [['sequence', options.sequencePath], ['matrix', options.matrixPath], ['manifest', options.manifestPath]];
  const shared = sharedCompiler();
  await shared.prepare();
  const sources = new Map(paths.map(([name, target]) => [name, target !== null ? readBytes(target) : null]));
  const scene = shared.projectPrepared({
    dataset: options.dataset,
    sequenceDataset: options.sequenceDataset,
    sequence: got(sources, 'sequence') as Buffer,
    matrix: sources.get('matrix') ?? null,
    manifest: got(sources, 'manifest') as Buffer,
  });
  afterProjection?.();
  for (const [name, target] of paths) {
    let unchanged: boolean;
    try {
      unchanged = target === null || fs.readFileSync(target).equals(got(sources, name) as Buffer);
    } catch {
      unchanged = false;
    }
    if (!unchanged) throw new ConfigureSourceChanged('Configure ' + name + ' changed while preparing the scene; retry');
  }
  return scene;
}
