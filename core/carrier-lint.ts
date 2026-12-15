import { cartIndex, cartInstallIndex, cartStationResolver, isCarryEvent, memberOccurrence, stepOrderIndex } from './carts.js';
import type { TimelineSequence } from './stage-timeline.js';

interface CarrierCandidateFinding {
  code: 'cart-carries-by-hand';
  cartId: string;
  label: string;
  stepKey: string;
  stations: { station: string; atoms: number; rows: string[] }[];
  message: string;
}

export function carrierCandidateFindings(seq: TimelineSequence | null | undefined): CarrierCandidateFinding[] {
  const resolver = cartStationResolver();
  if (!seq || typeof resolver?.row !== 'function') return [];
  const rowOf = resolver.row;
  const order = stepOrderIndex(seq);
  const installed = cartInstallIndex(seq);
  const carts = cartIndex(seq);
  const atoms = new Map((seq.groups || []).filter(group => group?.id).map(group => [String(group.id), group]));
  const placement = (atomId: string): { station: string; row: string } | null => {
    const members = atoms.get(atomId)?.members || [];
    if (!members.length) return null;
    let station: string | null = null, row: string | null = null;
    for (const member of members) {
      const occurrence = memberOccurrence(member);
      const here = resolver(occurrence);
      const line = rowOf(occurrence);
      if (!here || line == null || (station != null && (here !== station || line !== row))) return null;
      station = here;
      row = String(line);
    }
    return station && !station.startsWith('_') ? { station, row: row || '' } : null;
  };
  const handedOver = new Map<string, Set<string>>();
  for (const cart of carts.values()) for (const event of cart.history || []) {
    if (!event?.into || !Array.isArray(event.remove)) continue;
    const key = event.into + '|' + event.step;
    let set = handedOver.get(key);
    if (!set) handedOver.set(key, set = new Set<string>());
    event.remove.forEach(atom => set.add(String(atom)));
  }
  const findings: CarrierCandidateFinding[] = [];
  for (const cart of carts.values()) for (const event of cart.history || []) {
    if (!event || isCarryEvent(event) || !Array.isArray(event.add) || !event.add.length) continue;
    const at = order.get(String(event.step));
    if (at == null) continue;
    const inserted = handedOver.get(cart.id + '|' + event.step);
    const byStation = new Map<string, { atoms: number; rows: Set<string> }>();
    for (const raw of event.add) {
      const atom = String(raw), first = installed.get(atom);
      if (first == null || !(first < at) || inserted?.has(atom)) continue;
      const where = placement(atom);
      if (!where) continue;
      let entry = byStation.get(where.station);
      if (!entry) byStation.set(where.station, entry = { atoms: 0, rows: new Set<string>() });
      entry.atoms++;
      entry.rows.add(where.row);
    }
    const stations = [...byStation].filter(([, entry]) => entry.atoms >= 2 && entry.rows.size >= 2)
      .map(([station, entry]) => ({ station, atoms: entry.atoms, rows: [...entry.rows].sort() }))
      .sort((a, b) => a.station.localeCompare(b.station));
    if (!stations.length) continue;
    const label = String(cart.label || cart.id), plural = stations.length > 1;
    findings.push({
      code: 'cart-carries-by-hand', cartId: cart.id, label, stepKey: String(event.step), stations,
      message: '"' + label + '" re-carts installed atoms of ' + stations.map(entry => entry.station + ' (' + entry.atoms + ' atoms from ' + entry.rows.length + ' rows)').join(', ')
        + ' by hand, so an option added to ' + (plural ? 'those stations' : 'that station') + ' later will not ride along. If the cart carries '
        + (plural ? 'them' : 'it') + ', give this event carry: ' + JSON.stringify(stations.map(entry => entry.station)) + ' (set-cart-carry) instead of the list.'
    });
  }
  return findings;
}
