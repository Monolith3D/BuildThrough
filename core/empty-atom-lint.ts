import { cartIndex, cartOwnAtomsAt, stepOrderIndex } from './carts.js';
import { groupMemberIndex, type TimelineSequence } from './stage-timeline.js';

interface EmptyAtomFinding {
  code: 'cart-holds-empty-atom';
  cartId: string;
  label: string;
  atomId: string;
  stepKeys: string[];
  message: string
}

function stepRuns(stepKeys: string[], order: Map<string, number>): string {
  const runs: string[][] = [];
  let last = -2;
  for (const key of stepKeys) {
    const at = order.get(key) as number;
    if (at === last + 1 && runs.length) (runs[runs.length - 1] as string[]).push(key); else runs.push([key]);
    last = at;
  }
  return runs.map(run => run.length > 1 ? run[0] + ' to ' + run[run.length - 1] : String(run[0])).join(', ');
}

export function emptyAtomCartFindings(seq: TimelineSequence | null | undefined): EmptyAtomFinding[] {
  if (!seq) return [];
  const known = new Map((Array.isArray(seq.groups) ? seq.groups : []).filter(g => g?.id).map(g => [String(g.id), g]));
  const parts = groupMemberIndex(seq);
  const empty = (atom: string) => known.has(atom) && !(parts.get(atom) || []).length;
  if (![...known.keys()].some(empty)) return [];
  const order = stepOrderIndex(seq), keyAt: string[] = [];
  order.forEach((at, key) => { keyAt[at] = key; });
  const findings: EmptyAtomFinding[] = [];
  for (const cart of cartIndex(seq).values()) {
    const events = new Set<number>();
    for (const event of cart.history || []) {
      const at = event && order.get(String(event.step));
      if (at != null) events.add(at);
    }
    if (!events.size) continue;
    const held = new Map<string, string[]>();
    let members: string[] = [];
    for (let at = Math.min(...events); at < keyAt.length; at++) {
      const key = keyAt[at];
      if (key == null) continue;
      if (events.has(at)) members = cartOwnAtomsAt(seq, cart.id, key).filter(empty);
      for (const atom of members) {
        let list = held.get(atom);
        if (!list) held.set(atom, list = []);
        list.push(key);
      }
    }
    const label = String(cart.label || cart.id);
    for (const [atomId, stepKeys] of held) {
      const name = String(known.get(atomId)?.name || '');
      findings.push({
        code: 'cart-holds-empty-atom', cartId: cart.id, label, atomId, stepKeys,
        message: '"' + label + '" holds atom ' + atomId + (name && name !== atomId ? ' ("' + name + '")' : '') + ', which has no parts, at ' + stepRuns(stepKeys, order) + '. Remove it from the cart, or give the atom its parts.'
      });
    }
  }
  return findings;
}
