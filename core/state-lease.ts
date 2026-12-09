export interface Lease {
  current(): boolean;
}

export function leaseOf(check: () => boolean): Lease {
  return { current: check };
}

export function allLeases(...leases: Lease[]): Lease {
  return { current: () => leases.every(lease => lease.current()) };
}

interface Generation {
  begin(): Lease;
  lease(): Lease;
}

export function generation(): Generation {
  let epoch = 0;
  const at = (seen: number): Lease => ({ current: () => seen === epoch });
  return { begin: () => at(++epoch), lease: () => at(epoch) };
}
