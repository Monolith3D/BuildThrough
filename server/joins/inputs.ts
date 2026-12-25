import path from 'node:path';
import { collisionProxyStamp, STANDARD_COMPONENTS_ENV } from '../../pipeline/standard_components.ts';
import { NATIVE_LIBRARY_INDEX } from '../cad_source_identity.ts';
import { CHECKER_VERSION } from '../checker_version.ts';
import { localRegistryFile, projectFolder } from '../dataset_documents.ts';
import { builderFile } from '../project_files.ts';
import { buildSources, geometryEngine } from './engine.ts';
import { fileStamp, type Project, registryRow, rowFolder, type Seat } from './project.ts';
import { buildSources as nativeBuildSources, fileSha } from './solidcraft.ts';
import { errMsg, sha256 } from './util.ts';

const proofSourceCache = new WeakMap<Project, { key: string; files: string[]; missing: string[]; stamps: string[] }>();

export function proofInputIdentity(project: Project): string {
  const row = registryRow(project.dataset, project.root);
  const base = rowFolder(row, project.root);
  const engine = process.env['STUDIO_GEOMETRY_ENGINE'];
  const identities = [base, ...[...project.partners?.values() ?? []].map(({ dataset, root }) => rowFolder(registryRow(dataset, root), root))].flatMap(own => ['fusion_identity.json', 'cad_sources.json'].map(name => path.join(own, name)));
  const files = new Set<string>([
    ...project.inputs, builderFile(project.root, 'registry'), localRegistryFile(builderFile(project.root, 'registry')), ...identities,
  ]);
  if (engine && engine !== 'opencascade' && engine !== 'solidcraft') files.add(engine.includes('#') ? engine.slice(0, engine.lastIndexOf('#')) : engine);
  const missing: string[] = [], nativeSources = geometryEngine().buildSources === nativeBuildSources;
  const folder = project.projectId ? projectFolder(project.root, project.projectId) : base;
  const cadRoot = process.env['JOINS_CAD_SOURCE_ROOT'] ?? process.env['STUDIO_CAD_SOURCE_ROOT'] ?? '';
  const cadStamp = nativeSources ? fileStamp(path.join(folder, 'cad_sources.json')) : '';
  const fusionStamp = nativeSources ? fileStamp(path.join(folder, 'fusion_identity.json')) : '';
  const sourceKey = nativeSources ? JSON.stringify([
    project.root, project.dataset, project.projectId, project.contentHash,
    process.env['JOINS_CAD_SOURCE_ROOT'] ?? '', process.env['STUDIO_CAD_SOURCE_ROOT'] ?? '', process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT'] ?? '',
    process.env[STANDARD_COMPONENTS_ENV] ?? '', engine ?? '', process.env['MONOLITH_STUDIO_STATE_ROOT'] ?? '', collisionProxyStamp(),
    fusionStamp, cadStamp, identities.map(fileStamp), fileStamp(path.join(folder, 'shared.glb')), fileStamp(path.join(folder, 'manifest.json')),
    cadRoot ? fileStamp(path.join(cadRoot, NATIVE_LIBRARY_INDEX)) : '',
    [...project.checkSamples.values()].map(s => [s.key, s.seatsHash]),
  ]) : '';
  const hit = nativeSources ? proofSourceCache.get(project) : undefined;
  if (hit && hit.key === sourceKey && hit.files.every((f, i) => fileStamp(f) === hit.stamps[i])) {
    for (const f of hit.files) files.add(f);
    missing.push(...hit.missing);
  } else {
    const discovered = new Set<string>(), listed = new Set<Seat>();
    for (const [sample, ids] of [...project.checkSamples.values()].flatMap(own => [[own, own.occIds], [own, new Set(own.narration?.keys())]] as const)) {
      const seats = [...ids].flatMap(id => sample.seat(id) ?? []);
      if (!ids.size || (nativeSources && listed.size && seats.every(seat => listed.has(seat)))) continue;
      try {
        const source = buildSources(project, sample, ids);
        for (const file of [...source.files, ...(source.inputs ?? [])]) {
          discovered.add(file);
          files.add(file);
        }
        for (const seat of seats) listed.add(seat);
      }
      catch (error) { missing.push(errMsg(error)); }
    }
    if (nativeSources && (!missing.length || (!cadRoot && !process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT']) || (cadStamp === 'missing' && fusionStamp === 'missing' && !project.sceneAssets?.length))) {
      const list = [...discovered];
      proofSourceCache.set(project, { key: sourceKey, files: list, missing: [...missing], stamps: list.map(fileStamp) });
    }
  }
  const digests = [...files].sort().map(file => {
    try { return [file, fileSha(file)]; } catch { return [file, 'missing']; }
  });
  return sha256(JSON.stringify([CHECKER_VERSION, digests, missing]));
}
