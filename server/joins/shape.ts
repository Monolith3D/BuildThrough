import type { Join } from './model.ts';
import type { Arrival, Instance, NodeModel } from './resolve.ts';
import { memoWeak, sha256 } from './util.ts';

const JOIN = ['id', 'verb', 'base', 'parts', 'sets', 'context', 'operations', 'workingFrame', 'rests'] as const satisfies readonly (keyof Join)[];
const NODE = ['exists', 'label', 'chapter', 'lifetime', 'preparation', 'context', 'worked'] as const satisfies readonly (keyof NodeModel)[];
const INSTANCE = ['id', 'index', 'origin', 'startParts', 'baseParts', 'partsAfter'] as const satisfies readonly (keyof Instance)[];
const ARRIVAL = ['input', 'kind', 'occ', 'order', 'sub', 'unit', 'short', 'screw', 'blind', 'held', 'stackScrew', 'threadedOnto', 'startLegs'] as const satisfies readonly (keyof Arrival)[];

export type ShapedJoin = Pick<Join, (typeof JOIN)[number]> & { inputs?: Pick<readonly unknown[], 'length'> };
export type ShapedArrival = Pick<Arrival, (typeof ARRIVAL)[number]>;
export type ShapedInstance = Pick<Instance, (typeof INSTANCE)[number]> & { arrivals: readonly ShapedArrival[] };
export type ShapedNode<I extends ShapedInstance = ShapedInstance> = Pick<NodeModel, (typeof NODE)[number]> & { join: ShapedJoin; instances: readonly I[] };

const listTexts = new WeakMap<readonly string[], string>(), shapeTexts = new WeakMap<ShapedNode, string>(), instanceTexts = new WeakMap<ShapedInstance, string>();
export const listKey = (list: readonly string[]): string => list.length <= 4 ? list.join('+') : memoWeak(listTexts, list, () => `#${sha256(list.join('+'))}`);
const values = <T extends object>(from: T, names: readonly (keyof T)[]): unknown[] => names.map(name => { const value: unknown = from[name]; return Array.isArray(value) && typeof value[0] === 'string' ? listKey(value as string[]) : value instanceof Map ? [...value] : value; });
export const instanceText = (inst: ShapedInstance): string => memoWeak(instanceTexts, inst, () => sha256(JSON.stringify([values(inst, INSTANCE), inst.arrivals.map(a => values(a, ARRIVAL))])));
export const shapeText = (node: ShapedNode | undefined): string => node ? memoWeak(shapeTexts, node, () => sha256(JSON.stringify([values(node.join, JOIN), node.join.inputs?.length, values(node, NODE), node.instances.map(instanceText)]))) : '';
