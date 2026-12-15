import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { commitLock, createExclusive, createTempFile, makeFolders, removeFile, replaceFile, resolvePath, statPath, writeBytes } from '../server/files.ts';
import { recordWrite } from '../server/studio_revision_history.ts';
import { runtime, strftime } from '../server/runtime.ts';
import { DatasetRegistryError, jsonBytes, loadRegistry, pathForReport, registryConfig, validateRegistry, type Registry } from './dataset_registry.ts';

export const configureRegistryBackupRoot = (target: string | null): void => {
  registryConfig.REGISTRY_BACKUP_ROOT = target !== null ? resolvePath(target) : null;
};

export function registryBackupPath(registryPath: string | null = null): string {
  const target = registryPath ?? registryConfig.REGISTRY_PATH;
  const name = `${path.basename(target)}.${strftime(runtime().utcNow(), '%Y%m%dT%H%M%S%fZ')}-${runtime().uuid4Hex()}.bak`;
  return path.join(registryConfig.REGISTRY_BACKUP_ROOT ?? path.dirname(target), name);
}

export const registryHooks = { replace: (source: string, target: string): void => replaceFile(source, target) };

function replaceRegistry(target: string, candidate: Registry, expectedBytes: Buffer): void {
  makeFolders(path.dirname(target));
  const newBytes = jsonBytes(candidate);
  const tmp = createTempFile(path.dirname(target), path.basename(target) + '.', '.tmp');
  try {
    writeBytes(tmp, newBytes);
    loadRegistry(tmp);
    commitLock(target, () => {
      let oldBytes: Buffer | null = null;
      try {
        oldBytes = fs.readFileSync(target);
      } catch (error) {
        if ((error as { code?: string }).code !== 'ENOENT') throw error;
      }
      if (oldBytes === null || !oldBytes.equals(expectedBytes)) throw new DatasetRegistryError('stale registry revision');
      fs.chmodSync(tmp, statPath(target).mode & 0o7777);
      registryHooks.replace(tmp, target);
      try { recordWrite(target, candidate, oldBytes, newBytes); } catch {}
    });
  } finally { removeFile(tmp, true); }
}

export function saveRegistry(candidate: Registry, expectedBytes: Buffer, registryPath: string | null = null): { backup: string; newRegistryRev: string } {
  const target = registryPath ?? registryConfig.REGISTRY_PATH;
  validateRegistry(candidate);
  const backup = registryBackupPath(target);
  makeFolders(path.dirname(backup));
  createExclusive(backup, expectedBytes);
  try { replaceRegistry(target, candidate, expectedBytes); }
  catch (error) {
    removeFile(backup, true);
    throw error;
  }
  return { backup: pathForReport(backup), newRegistryRev: crypto.createHash('sha256').update(jsonBytes(candidate)).digest('hex') };
}
