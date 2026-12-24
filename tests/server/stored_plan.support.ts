import type { Graph } from '../../server/joins/model.ts';
import * as store from '../../server/joins/store.ts';

/** Puts an assembly plan a test made up, also a wrong one, on disk the way the store keeps one. */
export const storePlan = (file: string, graph: object): void => store.storePlan(file, graph as Graph);
