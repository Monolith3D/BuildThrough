import { OperationError } from './errors.ts';
import { GATE } from './builder_contexts.ts';

class SequenceGateUnavailable extends OperationError {}

export async function gateReady(): Promise<void> {
  try {
    await GATE.ready();
  } catch (error) {
    throw new SequenceGateUnavailable(`the Builder sequence validator could not start: ${errorText(error)}`);
  }
}

function errorText(error: unknown): string {
  const carrier = error as { message?: unknown } | null | undefined;
  return String((carrier && carrier.message) || error || 'sequence validation failed');
}
