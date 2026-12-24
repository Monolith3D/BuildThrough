import { isLeftOut, leftOut, type Build, type BuildProject } from './build-projects.js';
import { BuildGuide } from './guide.js';
import { backgroundParts, type MatrixRow } from './matrix-selection-domain.js';
import { occurrenceRegistryKey } from './util.js';

export interface ConfigureHidden { outOfBuild: Set<string>; hidden: Set<string> }

export function configureHides(matrix: { rows?: readonly MatrixRow[] } | null | undefined): (key: string) => boolean {
  const background = new Set([...backgroundParts(matrix)].map(name => name.includes('|') ? name : occurrenceRegistryKey(name)));
  return key => background.has(key);
}

export function hiddenParts(build: Build, project: BuildProject, parts: readonly { occId?: string }[]): ConfigureHidden {
  const { matrix, config, guide } = project, left = leftOut(build, project), hides = configureHides(matrix), outOfBuild = new Set<string>(), hidden = new Set<string>();
  const judge = (name: string, key: string, out: boolean) => {
    if (out) outOfBuild.add(name);
    if (out || hides(key)) hidden.add(name);
  };
  for (const part of parts) if (part.occId) { const key = occurrenceRegistryKey(part.occId); judge(part.occId, key, left.has(key)); }
  if (guide) {
    const open = new BuildGuide(guide, { config, has: key => !isLeftOut(left, key) });
    for (const { key } of guide.drawn) judge(key, key, !open.holds(key));
  }
  return { outOfBuild, hidden };
}
