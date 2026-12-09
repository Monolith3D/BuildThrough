import path from 'node:path';
import { OperationError } from './errors.ts';
import { GATE } from './builder_contexts.ts';

class SequenceGateUnavailable extends OperationError {}

interface CartModule {
  setCartStationsDataRoot(root: string): void;
}

let dataRoot = path.resolve(path.join(import.meta.dirname, '..'));

export function setGateDataRoot(root: string): void {
  dataRoot = path.resolve(root);
  if (GATE.loaded) GATE.call(() => cartModule().setCartStationsDataRoot(dataRoot));
}

function cartModule(): CartModule {
  return GATE.module<CartModule>('scripts/cart_stations_node.ts');
}

export async function gateReady(): Promise<void> {
  const fresh = !GATE.loaded;
  try {
    await GATE.ready();
  } catch (error) {
    throw new SequenceGateUnavailable(`the Builder sequence validator could not start: ${errorText(error)}`);
  }
  if (fresh) GATE.call(() => cartModule().setCartStationsDataRoot(dataRoot));
}

function errorText(error: unknown): string {
  const carrier = error as { message?: unknown } | null | undefined;
  return String((carrier && carrier.message) || error || 'sequence validation failed');
}
