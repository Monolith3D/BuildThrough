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
