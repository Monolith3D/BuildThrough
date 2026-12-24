import fs from 'node:fs';
import { BoxGeometry, MeshBasicMaterial, type Object3D, type Texture } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { manifestParts } from '../../core/bom.js';
import { loadBeltDescriptorData } from '../../core/belt-driver/index.js';
import { loadMemberSections, overlayGeneratedMembers, parseMemberSpecs } from '../../core/generated-members.js';
import type { Guide } from '../../core/guide.ts';
import { buildMeshLib, type MeshLibrary } from '../../core/meshlib.js';
import { profileFilePath } from '../../core/profile-sweep.js';
import { contextGeneratorByKind } from '../../core/project-plugins.js';
import { loadSceneAssetLibrary } from '../../core/scene-asset-runtime.js';
import { sani } from '../../core/util.js';
import { projectFolder } from '../dataset_documents.ts';
import { ensureNodePluginsLoaded } from '../plugin_runtime.ts';
import { DERIVED_DIR, folderName, sourceFile, standardComponentsRoot } from '../project_files.ts';
import { partnerModel } from '../scene_assets.ts';

export interface PlayerModel {
  library: MeshLibrary;
  boxesOnly: boolean;
  descriptors: unknown;
  borrowed: Awaited<ReturnType<typeof loadSceneAssetLibrary>>;
}

export async function loadPlayerModel(root: string, project: string, guide: Guide, onRead?: (file: string) => void): Promise<PlayerModel> {
  await ensureNodePluginsLoaded({ builderRoot: root });
  const base = projectFolder(root, project).replace(/[\\/]?$/, '/'), loader = new GLTFLoader();
  loader.register(() => ({ name: 'no-pictures', loadTexture: () => Promise.resolve(null as unknown as Texture) }));
  const bytes = (rel: string): Buffer<ArrayBuffer> => { const file = sourceFile(root, rel); onRead?.(file); return fs.readFileSync(file); };
  const optional = (rel: string): unknown => fs.existsSync(sourceFile(root, rel)) ? JSON.parse(bytes(rel).toString('utf8')) as unknown : null;
  const read = <T>(rel: string): Promise<T> => Promise.resolve(JSON.parse(bytes(rel).toString('utf8')) as T);
  const scene = async (rel: string): Promise<{ scene: Object3D }> => { const data = bytes(rel); return loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), ''); };

  const file = base + folderName('meshLibrary'), boxesOnly = !fs.existsSync(sourceFile(root, file)), library = boxesOnly ? boxLibrary(optional(base + folderName('manifest')), optional(base + DERIVED_DIR + folderName('boundingBoxes'))) : buildMeshLib((await scene(file)).scene), members = parseMemberSpecs(optional(base + folderName('members'))).filter(({ profile }) => fs.existsSync(sourceFile(root, profileFilePath(profile))));
  if (members.length) overlayGeneratedMembers(library, members, await loadMemberSections(members, read));
  const descriptors = optional(base + folderName('smartObjects'));
  if (guide.drawn.length) await loadBeltDescriptorData(descriptors, base, read);
  for (const kind of new Set(guide.drawn.map(object => object.kind))) await contextGeneratorByKind(kind)?.prepareNode?.({ builderRoot: root, standardComponentsDir: standardComponentsRoot(), readBytes: bytes });
  const borrowed = await loadSceneAssetLibrary(descriptors, read, scene, library, async id => {
    const { manifest, library: file } = partnerModel(root, id);
    return { manifest, scene: (await scene(file)).scene };
  });
  return { library, boxesOnly, descriptors, borrowed };
}

function boxLibrary(manifest: unknown, index: unknown): MeshLibrary {
  const library: MeshLibrary = new Map(), known = (index as { geometries?: Record<string, { bounds?: number[][] }> } | null)?.geometries ?? {};
  for (const { comp, geomId } of manifestParts(manifest as Parameters<typeof manifestParts>[0])) {
    const [min, max] = known[geomId ?? '']?.bounds ?? [], name = sani(comp || geomId || '');
    if (!min || !max || library.has(name)) continue;
    const size = max.map((v, i) => v - (min[i] ?? 0));
    library.set(name, [{ geom: new BoxGeometry(...size).translate(...(size.map((v, i) => v / 2 + (min[i] ?? 0)) as [number, number, number])), mat: new MeshBasicMaterial(), meshIndex: 0 }]);
  }
  return library;
}
