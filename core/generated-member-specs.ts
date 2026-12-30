import type { DatasetRow } from './datasets.js';
import type { PatientReader } from './patient-read.js';

export type MemberRotation = readonly (readonly number[])[];
export interface MemberFastener { part: string; library: string; rotation: MemberRotation; translationMm: readonly number[] }

export interface MemberSpec {
  comp: string;
  kind: 'extrusion' | 'rail';
  profile: string;
  lengthMm: number;
  holes?: { pitchMm: number; throughDiaMm: number; counterboreDiaMm: number; counterboreDepthMm: number; leadInChamferMm: number };
  fasteners?: readonly MemberFastener[];
  rotation: MemberRotation;
  translationMm: readonly number[];
  cadBoundsMm: { min: readonly number[]; max: readonly number[] };
  finish: { body: string; cutEnd: string };
}

export const MEMBERS_FILE = 'members.json';

const membersByProject = new Map<string, readonly MemberSpec[]>();

export function parseMemberSpecs(value: unknown): readonly MemberSpec[] {
  return Array.isArray(value) ? value.filter((item): item is MemberSpec => !!item && typeof item === 'object' && typeof (item as MemberSpec).comp === 'string'
    && ((item as MemberSpec).kind === 'extrusion' || (item as MemberSpec).kind === 'rail') && typeof (item as MemberSpec).profile === 'string'
    && typeof (item as MemberSpec).lengthMm === 'number') : [];
}

export function setGeneratedMembers(project: unknown, specs: readonly MemberSpec[] | null): void {
  const key = String(project || '');
  if (!key) return;
  if (specs?.length) membersByProject.set(key, specs);
  else membersByProject.delete(key);
}

export const generatedMembersFor = (project: unknown): readonly MemberSpec[] => membersByProject.get(String(project || '')) || [];
export const memberProfileIds = (specs: readonly MemberSpec[]): string[] => [...new Set(specs.map(spec => spec.profile))];

// A failed drawing may leave the guide usable, but its hardware is needed for STEP.
// Keep the original loader with its dataset, including for a partner in a combined build.
const incomplete = new WeakMap<DatasetRow, () => Promise<void>>();

export async function loadMemberDrawing(dataset: DatasetRow, draw: () => Promise<void>): Promise<void> {
  incomplete.set(dataset, draw);
  await draw();
  if (incomplete.get(dataset) === draw) incomplete.delete(dataset);
}

export async function ensureMemberDrawing(dataset: DatasetRow, read: PatientReader): Promise<void> {
  const draw = incomplete.get(dataset);
  if (!draw) return;
  try {
    await read(() => draw());
  } catch (cause) {
    throw new Error('Some of its parts could not be loaded.', { cause });
  }
  if (incomplete.get(dataset) === draw) incomplete.delete(dataset);
}
