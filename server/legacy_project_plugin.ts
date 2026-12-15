import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as FrameContext from '../core/frame-context.js';
import type * as FrameModel from '../core/frame-model.js';
import type * as FrameScene from '../core/frame-scene.js';
import type * as ProjectPlugins from '../core/project-plugins.js';

const taggedCoreUrl = (builderRoot: string, file: string, tag: string): string => {
  const base = pathToFileURL(path.join(path.resolve(builderRoot), 'core', file)).href;
  return tag ? `${base}?builderctx=${tag}` : base;
};

const utf8 = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');

export async function registerLegacyNodePlugin(options: { builderRoot: string; graphTag?: string }): Promise<void> {
  const tag = options.graphTag ?? '';
  const root = fs.existsSync(path.join(path.resolve(options.builderRoot), 'core', 'project-plugins.js'))
    ? options.builderRoot
    : path.resolve(import.meta.dirname, '..');
  const plugins = await import(taggedCoreUrl(root, 'project-plugins.js', tag)) as typeof ProjectPlugins;
  if (plugins.contextGenerator('frame')) return;
  const fc = await import(taggedCoreUrl(root, 'frame-context.js', tag)) as typeof FrameContext;
  if (plugins.contextGenerator(fc.FRAME_CONTEXT_GENERATOR)) return;
  plugins.registerContextGenerator({
    id: fc.FRAME_CONTEXT_GENERATOR,
    smartKind: fc.FRAME_CONTEXT_KIND,
    hostAxes: fc.FRAME_HOST_AXES,
    normalizeDeclared(raw) {
      const regionProblems = fc.frameContextRegionProblems(raw['region']);
      const standoffProblems = fc.frameContextStandoffProblems(raw['standoff']);
      const out: { region?: unknown; standoff?: Record<string, number>; problems: string[] } = {
        problems: [...regionProblems, ...standoffProblems].map(p => 'context.' + p),
      };
      if (!regionProblems.length) {
        const region = raw['region'] as FrameContext.FrameContextRegion;
        out.region = { at: region.at, from: [...region.from], to: [...region.to] };
      }
      if (!standoffProblems.length && raw['standoff'] !== undefined) {
        out.standoff = { ...(raw['standoff'] as Record<string, number>) };
      }
      return out;
    },
    specProblems(spec) {
      return fc.frameContextSpecProblems(spec);
    },
    resolveSample({ matrix, hostParams, declared, sampleLabel, joinId }) {
      const fail = (code: string, message: string, alternatives?: string[]): ProjectPlugins.ContextSampleResult =>
        ({ ok: false, problem: { code, message, ...(alternatives ? { alternatives } : {}) } });
      const { config, problems: refused } = fc.frameContextConfig(matrix, hostParams, declared.choices ?? {}, declared.compare ?? {});
      if (!config) {
        return fail(
          'CONTEXT_NOT_OFFERED',
          `${joinId}: its context is not a frame the frame tree offers for ${sampleLabel}: ${refused.join('; ')}`,
          ['limit the operation with when to the builds the context fits', 'choose a combination the frames tree offers'],
        );
      }
      const input = fc.frameContextInput(matrix, config);
      const size = (id: string): number => {
        const v = Number(hostParams[id]);
        return Number.isFinite(v) ? v : 250;
      };
      const spec: Pick<FrameContext.FrameContextSpec, 'region' | 'standoff' | 'subjects'> = {
        region: declared.region as FrameContext.FrameContextRegion,
        ...(declared.standoff ? { standoff: declared.standoff } : {}),
        ...(declared.subjects ? { subjects: declared.subjects } : {}),
      };
      let found: ReturnType<typeof fc.frameContextParts>;
      try {
        found = fc.frameContextParts({ ...input, build_x: size('build_x'), build_y: size('build_y') }, spec);
      } catch (error) {
        return fail('CONTEXT_NOT_OFFERED', `${joinId}: the frame law refuses its context for ${sampleLabel}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (found.unsupported.length) {
        return fail(
          'CONTEXT_UNSUPPORTED',
          `${joinId}: its region reaches ${found.unsupported.join(', ')} at ${sampleLabel}, which a context does not draw yet, and the frame would be shown without it`,
          ['keep the region clear of the gasketed panels', 'choose gasket N'],
        );
      }
      const box = fc.frameContextBox(found.parts);
      if (!box) {
        return fail(
          'CONTEXT_EMPTY',
          `${joinId}: its region holds no part of the frame at ${sampleLabel}`,
          ['move the region onto the frame: from and to are mm from the anchor, outward positive'],
        );
      }
      const roles = new Set(found.parts.map(p => String(p.role)));
      const absent = (declared.subjects ?? []).filter(s => !roles.has(s));
      if (absent.length) {
        return fail('CONTEXT_SUBJECT', `${joinId}: its subjects ${absent.join(', ')} are not in its region at ${sampleLabel} (it holds ${[...roles].sort().join(', ')})`);
      }
      return { ok: true, input, box: { min: [...box.min], max: [...box.max] }, subject: !!declared.subjects?.length };
    },
    compileRecord(declared, inputs) {
      const context: FrameContext.FrameContextSpec = {
        region: declared.region as FrameContext.FrameContextRegion,
        ...(declared.standoff ? { standoff: declared.standoff } : {}),
        ...(declared.subjects ? { subjects: declared.subjects } : {}),
        inputs: inputs.map(item => ({ when: item.when, input: item.input as FrameContext.FrameContextInput })),
      };
      return { initialState: declared.subjects?.length ? 'subject' : 'context', context };
    },
    clipWindow(spec, config, dimensions) {
      const owned = spec as FrameContext.FrameContextSpec;
      const input = fc.frameContextInputFor(owned, config);
      if (!input) return null;
      return fc.frameContextParts({ ...input, build_x: Number(dimensions['build_x'] ?? 250), build_y: Number(dimensions['build_y'] ?? 250) }, owned).region;
    },
    async prepareNode({ builderRoot, standardComponentsDir, readBytes }) {
      const [, model, scene] = await Promise.all([
        import(taggedCoreUrl(builderRoot, 'frame-context-driver.js', tag)),
        import(taggedCoreUrl(builderRoot, 'frame-model.js', tag)) as Promise<typeof FrameModel>,
        import(taggedCoreUrl(builderRoot, 'frame-scene.js', tag)) as Promise<typeof FrameScene>,
      ]);
      const catalogFile = standardComponentsDir ? path.join(standardComponentsDir, model.FRAME_CATALOG_FILE) : null;
      if (catalogFile && fs.existsSync(catalogFile)) {
        const parsed: unknown = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
        if (model.isFrameCatalog(parsed)) model.setFrameCatalog(parsed);
      }
      scene.setFrameSections(Object.fromEntries(
        [...Object.entries(scene.frameProfileFiles()), ...Object.entries(scene.frameRailProfileFiles())].map(
          ([id, name]) => [id, JSON.parse(utf8(readBytes(scene.profileFilePath(name)))) as never],
        ),
      ));
    },
  });
}
