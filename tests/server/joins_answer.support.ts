// What the joins tests read of an answer of the API, which types only what every answer has.
import type { Answer } from '../../server/joins/api.ts';
import type { CompileResult } from '../../server/joins/compile.ts';
import type { Problem } from '../../server/joins/model.ts';

export type Json = Record<string, unknown>;
export type WalkAnswer = Answer & Pick<CompileResult, 'steps' | 'stats'>;
export interface BriefAnswer extends Answer { samples: { exists: boolean; instances?: { members: Members; arrivals: Arriving[] }[] }[] }
interface Members { count: number; occ: string[]; inherited: string[]; added: string[]; byName: { name: string }[] }
interface Arriving { kind: string; screw?: boolean; count: number; occ: string[] }

export const problemsOf = (answer: Json): Problem[] => (answer['problems'] ?? []) as Problem[];
export const codes = (answer: Json): string[] => problemsOf(answer).map(p => p.code);
export const why = (answer: Json): string => JSON.stringify(answer['problems'] ?? answer['error'] ?? answer).slice(0, 800);
