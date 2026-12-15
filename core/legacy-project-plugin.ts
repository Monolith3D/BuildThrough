import type * as THREE from 'three';
import type { BuildMatrix } from './build-lanes.js';
import type { FrameContextRegion, FrameContextSpec } from './frame-context.js';
import { registerContextGenerator, registerGeneratorPlugin, registerSceneGenerator, type GeneratorContext } from './project-plugins.js';
import type { TimelineSequence } from './stage-timeline.js';

const pending = new Map<string, Promise<void>>();
function loadOnce(key: string, load: () => Promise<void>): Promise<void> {
  const existing = pending.get(key);
  if (existing) return existing;
  const task = load().catch((error: unknown) => {
    pending.delete(key);
    throw error;
  });
  pending.set(key, task);
  return task;
}

export async function ensureLegacyBrowserPlugin(need?: string): Promise<void> {
  if (need === 'belt:xy-belt') {
    return loadOnce(need, async () => {
      await import('./belt-driver/xy_belt_model.js');
    });
  }
  if (need === 'belt:z-belt') {
    return loadOnce(need, async () => {
      await import('./belt-driver/z_belt_model.js');
    });
  }
  if (need === 'sizing') {
    return loadOnce(need, async () => {
      const [, frameConfig, sizing] = await Promise.all([
        import('./gantry-sizing.js'),
        import('./frame-config.js'),
        import('./configure-sizing.js'),
      ]);
      const current = sizing.sizingEngine();
      if (current && !current.needsSizingAtBaseline) {
        sizing.registerSizingEngine({
          ...current,
          needsSizingAtBaseline(matrix, config) {
            const family = config?.type ?? config?.family;
            return family === 'FI'
              && config?.[frameConfig.gantryIncludeField(matrix as BuildMatrix | null | undefined)] === 'Y'
              && frameConfig.combinedFrameTier(config) !== '2020';
          },
        });
      }
    });
  }
  if (need === 'step:sized-subassemblies') {
    return loadOnce(need, async () => {
      const [{ sizedSubassembliesAdapter }, { registerStepAdapter }] = await Promise.all([
        import('./step-assembly/adapters/sized-subassemblies.js'),
        import('./step-assembly/adapters/index.js'),
      ]);
      registerStepAdapter('sized-subassemblies', sizedSubassembliesAdapter);
    });
  }
  if (need === 'context:frame-context') {
    return loadOnce(need, async () => {
      const [fc, driver] = await Promise.all([
        import('./frame-context.js'),
        import('./frame-context-driver.js'),
      ]);
      registerContextGenerator({
        id: fc.FRAME_CONTEXT_GENERATOR,
        smartKind: fc.FRAME_CONTEXT_KIND,
        hostAxes: fc.FRAME_HOST_AXES,
        normalizeDeclared(raw) {
          const problems = [
            ...fc.frameContextRegionProblems(raw.region).map(p => 'context.' + p),
            ...fc.frameContextStandoffProblems(raw.standoff).map(p => 'context.' + p),
          ];
          if (problems.length) return { problems };
          const region = raw.region as FrameContextRegion;
          const standoff = raw.standoff as Record<string, number> | undefined;
          return {
            region: { at: region.at, from: [...region.from], to: [...region.to] },
            ...(standoff ? { standoff: { ...standoff } } : {}),
            problems: [],
          };
        },
        specProblems: spec => fc.frameContextSpecProblems(spec),
        resolveSample({ matrix, hostParams, declared, sampleLabel, joinId }) {
          const { config, problems } = fc.frameContextConfig(matrix, hostParams, declared.choices ?? {}, declared.compare ?? {});
          if (!config) {
            return {
              ok: false,
              problem: {
                code: 'CONTEXT_NOT_OFFERED',
                message: `${joinId}: its context is not a frame the frame tree offers for ${sampleLabel}: ${problems.join('; ')}`,
                alternatives: ['limit the operation with when to the builds the context fits', 'choose a combination the frames tree offers'],
              },
            };
          }
          const input = fc.frameContextInput(matrix, config);
          const size = (id: string): number => {
            const value = Number(hostParams[id]);
            return Number.isFinite(value) ? value : 250;
          };
          let found: ReturnType<typeof fc.frameContextParts>;
          try {
            found = fc.frameContextParts(
              { ...input, build_x: size('build_x'), build_y: size('build_y') },
              {
                region: declared.region as FrameContextRegion,
                ...(declared.standoff ? { standoff: declared.standoff } : {}),
                ...(declared.subjects ? { subjects: declared.subjects } : {}),
              },
            );
          } catch (error) {
            return {
              ok: false,
              problem: {
                code: 'CONTEXT_NOT_OFFERED',
                message: `${joinId}: the frame law refuses its context for ${sampleLabel}: ${error instanceof Error ? error.message : String(error)}`,
              },
            };
          }
          if (found.unsupported.length) {
            return {
              ok: false,
              problem: {
                code: 'CONTEXT_UNSUPPORTED',
                message: `${joinId}: its region reaches ${found.unsupported.join(', ')} at ${sampleLabel}, which a context does not draw yet, and the frame would be shown without it`,
                alternatives: ['keep the region clear of the gasketed panels', 'choose gasket N'],
              },
            };
          }
          const box = fc.frameContextBox(found.parts);
          if (!box) {
            return {
              ok: false,
              problem: {
                code: 'CONTEXT_EMPTY',
                message: `${joinId}: its region holds no part of the frame at ${sampleLabel}`,
                alternatives: ['move the region onto the frame: from and to are mm from the anchor, outward positive'],
              },
            };
          }
          return { ok: true, input, box, subject: found.parts.some(p => p.subject) };
        },
        compileRecord(declared, inputs) {
          return {
            initialState: declared.subjects?.length ? 'subject' : 'context',
            context: {
              region: declared.region,
              ...(declared.standoff ? { standoff: declared.standoff } : {}),
              ...(declared.subjects ? { subjects: declared.subjects } : {}),
              inputs: inputs.map(item => ({ when: item.when, input: item.input })),
            },
          };
        },
        clipWindow(spec, config, dimensions) {
          const owned = spec as FrameContextSpec;
          const input = fc.frameContextInputFor(owned, config);
          if (!input) return null;
          return fc.frameContextParts(
            { ...input, build_x: Number(dimensions['build_x'] ?? 250), build_y: Number(dimensions['build_y'] ?? 250) },
            owned,
          ).region;
        },
        async prepareBrowser(host) {
          driver.setFrameContextHooks({ ready: host.onReady ?? null });
          await driver.prepareFrameContexts(host.sequence as TimelineSequence | null | undefined);
        },
      });
    });
  }
  if (!need || need === 'generator:frame' || need === 'step:frame') {
    return loadOnce('generator:frame', async () => {
      const [
        frameBuildMod,
        frameConfigMod,
        frameModelMod,
        framePlacementMod,
        frameSceneMod,
        printerConfigMod,
        printerGantryMod,
        frameStepMod,
        sizedSubMod,
        stepAdaptersIndex,
      ] = await Promise.all([
        import('./frame-build.js'),
        import('./frame-config.js'),
        import('./frame-model.js'),
        import('./frame-placement.js'),
        import('./frame-scene.js'),
        import('./printer-config.js'),
        import('./printer-gantry.js'),
        import('./step-assembly/adapters/frame.js'),
        import('./step-assembly/adapters/sized-subassemblies.js'),
        import('./step-assembly/adapters/index.js'),
      ]);
      const buildFor = (ctx: GeneratorContext) => {
        if (ctx.dataset?.generated !== frameBuildMod.FRAME_GENERATOR) return null;
        try {
          const ownGantry = !!(ctx.dataset?.printer as { source?: unknown } | undefined)?.source;
          return frameBuildMod.frameBuild(ctx.matrix, ctx.config, ctx.cfgSize, { ownGantry });
        } catch {
          return null;
        }
      };
      registerGeneratorPlugin({
        id: frameBuildMod.FRAME_GENERATOR,
        bomLines(ctx) {
          const build = buildFor(ctx);
          return build ? frameBuildMod.frameBuildLines(build).map(line => ({
            name: line.name,
            quantity: line.quantity,
            include: line.include,
            componentId: frameBuildMod.FRAME_KEY_PREFIX + (line.piece || line.name),
            category: 'self-sourced',
          })) : [];
        },
        cutFiles(ctx) {
          const build = buildFor(ctx);
          return build ? frameBuildMod.frameCutFiles(build) : [];
        },
        contributorReferenceBox(ctx) {
          if (ctx.dataset?.generated !== frameBuildMod.FRAME_GENERATOR) return null;
          const input = frameConfigMod.frameInputFromConfig(ctx.matrix, ctx.config, ctx.cfgSize);
          return framePlacementMod.placementsBox(
            framePlacementMod.framePlacements(frameModelMod.buildFrameModel(input))
              .filter(item => frameBuildMod.placementGroup(item) === 'printer-frame'),
          );
        },
        upgradeConfigCode(matrix, code) {
          return printerConfigMod.upgradePrinterCode(matrix, code);
        },
        configNotices(ctx) {
          if (ctx.dataset?.generated !== frameBuildMod.FRAME_GENERATOR) return [];
          if (!ctx.liveTabs.some(t => t.id === ctx.activeTab)) return [];
          if (!(ctx.matrix.axes ?? []).some(a => (a.id === 'family' || a.id === 'type' || a.id === 'shortshaft') && a.tab === ctx.activeTab)) return [];
          const warnings = printerConfigMod.printerGantrySelection(ctx.config, ctx.matrix).warnings;
          return warnings.length ? [{ key: 'printer-clearance', text: warnings.join(' ') }] : [];
        },
        previewKeys(row, registry) {
          const id = String(row.componentId || '');
          if (!id.startsWith(frameBuildMod.FRAME_KEY_PREFIX)) return null;
          const piece = id.slice(frameBuildMod.FRAME_KEY_PREFIX.length);
          for (const [key, entry] of registry) {
            const full = entry as { name?: string; narrationOnly?: boolean; meshes?: unknown[] };
            if (key.startsWith(frameBuildMod.FRAME_KEY_PREFIX) && full.name === piece && !full.narrationOnly && Array.isArray(full.meshes) && full.meshes.length > 0) {
              return [key];
            }
          }
          return [];
        },
      });
      registerSceneGenerator({
        id: frameBuildMod.FRAME_GENERATOR,
        phase: 'before-contributors',
        applies: ds => ds?.generated === frameBuildMod.FRAME_GENERATOR,
        async load({ models }) {
          const loader = models as { loadAsync: (path: string) => Promise<{ scene: THREE.Object3D }> };
          await Promise.all([frameSceneMod.loadFrameSections(), frameSceneMod.loadFrameHardware(loader)]);
        },
        sync() {
          const res = frameSceneMod.syncFrameScene();
          return { registryChanged: !!(res && (res.created || res.removed || res.hardwareAdded || res.hardwareRemoved)) };
        },
        dispose: () => frameSceneMod.disposeFrameScene(),
        boxKey: () => frameSceneMod.frameSceneBoxKey(),
        syncCameraLayers: camera => frameSceneMod.syncFrameLayer(camera),
        showOverlayLayers: camera => frameSceneMod.showFrameLayer(camera),
      });
      registerSceneGenerator({
        id: 'printer-gantry',
        phase: 'before-contributors',
        applies: ds => ds?.generated === frameBuildMod.FRAME_GENERATOR && !(ds.printer as { source?: unknown } | undefined)?.source,
        async load({ models }) {
          const loader = models as { loadAsync: (path: string) => Promise<{ scene: THREE.Object3D }> };
          await printerGantryMod.loadPrinterGantry(loader);
        },
        sync: () => ({ registryChanged: printerGantryMod.syncPrinterGantry() }),
        dispose: () => { printerGantryMod.syncPrinterGantry(); },
      });
      stepAdaptersIndex.registerGeneratedStepAdapter(frameBuildMod.FRAME_GENERATOR, frameStepMod.frameStepAdapter);
      stepAdaptersIndex.registerStepAdapter('sized-subassemblies', sizedSubMod.sizedSubassembliesAdapter);
    });
  }
}
