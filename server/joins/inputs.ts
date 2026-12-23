import path from 'node:path';
import { collisionProxyStamp, STANDARD_COMPONENTS_ENV } from '../../pipeline/standard_components.ts';
import { NATIVE_LIBRARY_INDEX } from '../cad_source_identity.ts';
import { CHECKER_VERSION } from '../checker_version.ts';
import { localRegistryFile, projectFolder } from '../dataset_documents.ts';
import { factsFileOf, partFactsDir } from '../part_facts.ts';
import { builderFile, sourceFile } from '../project_files.ts';
import { buildSources, geometryEngine } from './engine.ts';
import { listEvaluations } from './evaluate.ts';
import { acceptanceHistoryDigest } from './history.ts';
import { fileStamp, matrixFileOf, type Project, registryRow, rowFolder, type Sample } from './project.ts';
import { buildSources as nativeBuildSources, fileSha } from './solidcraft.ts';
import { storePaths } from './store.ts';
import { errMsg, memoWeak, sha256 } from './util.ts';

const proofSourceCache = new WeakMap<Project, { key: string; files: string[]; missing: string[]; stamps: string[] }>();

const partSamples = new WeakMap<Project, Sample[]>();
const eachPartOnce = (project: Project): Sample[] => memoWeak(partSamples, project, () => {
  const known = new Set<unknown>();
  return [...project.checkSamples.values()].filter(sample => {
    const seats = [...sample.occIds].map(id => sample.seat(id)), adds = !!sample.geometry || !known.size || seats.some(seat => seat && !known.has(seat));
    if (adds) for (const seat of seats) known.add(seat);
    return adds;
  });
});

export function proofInputIdentity(project: Project, forScope = false): string {
  const row = registryRow(project.dataset, project.root);
  const base = rowFolder(row, project.root);
  const paths = storePaths(project.dataset, project.root);
  const evalMeasures = listEvaluations(project.root, project.dataset).map(e => e.measure);
  const engine = process.env['STUDIO_GEOMETRY_ENGINE'];
  const files = new Set<string>([
    builderFile(project.root, 'registry'), localRegistryFile(builderFile(project.root, 'registry')), sourceFile(project.root, String(row.manifest)),
    matrixFileOf(row, project.root), factsFileOf(project.root, project.dataset), project.deflectionFile,
    path.join(base, 'derived/bbox_index.json'), path.join(partFactsDir(project.root, project.dataset), 'configuration.json'),
    path.join(base, 'fusion_identity.json'), path.join(base, 'cad_sources.json'),
    path.join(paths.dir, 'deflections.json'), path.join(paths.dir, 'omissions.json'), paths.history, ...evalMeasures,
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
    fusionStamp, cadStamp, fileStamp(path.join(folder, 'shared.glb')), fileStamp(path.join(folder, 'manifest.json')),
    cadRoot ? fileStamp(path.join(cadRoot, NATIVE_LIBRARY_INDEX)) : '', evalMeasures,
    [...project.checkSamples.values()].map(s => [s.key, s.seatsHash, s.geometry?.step ?? '', s.geometry ? fileStamp(s.geometry.step) : '']),
  ]) : '';
  const hit = nativeSources ? proofSourceCache.get(project) : undefined;
  if (hit && hit.key === sourceKey && hit.files.every((f, i) => fileStamp(f) === hit.stamps[i])) {
    for (const f of hit.files) files.add(f);
    missing.push(...hit.missing);
  } else {
    const discovered = new Set<string>();
    for (const sample of eachPartOnce(project)) {
      try {
        const source = buildSources(project, sample);
        for (const file of [...source.files, ...(source.inputs ?? [])]) {
          discovered.add(file);
          files.add(file);
        }
      }
      catch (error) { missing.push(errMsg(error)); }
    }
    if (nativeSources && (!missing.length || (!cadRoot && !process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT']) || (cadStamp === 'missing' && fusionStamp === 'missing' && !project.sceneAssets?.length))) {
      const list = [...discovered];
      proofSourceCache.set(project, { key: sourceKey, files: list, missing: [...missing], stamps: list.map(fileStamp) });
    }
  }
  if (forScope) {
    files.delete(matrixFileOf(row, project.root));
    files.delete(paths.history);
  }
  const digests = [...files].sort().map(file => {
    if (file === paths.history) return [file, acceptanceHistoryDigest(file)];
    try { return [file, fileSha(file)]; } catch { return [file, 'missing']; }
  });
  return sha256(JSON.stringify([CHECKER_VERSION, digests, missing]));
}
