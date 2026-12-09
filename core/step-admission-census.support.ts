// Test helpers over the headless Builder (server/frames/headless_builder.ts).
import { MODEL_STATE } from './state-model.js';
import { occurrenceRegistryKey } from '../server/frames/headless_builder.ts';

// The occurrences a live smart object stands in for, as the registry keys the
// detach marks.
export function replacedStaticKeysInRegistry(){
  const out=new Set<string>();
  MODEL_STATE.registry.forEach(entry=>{
    const smart=entry.smartObject;
    if(!smart) return;
    for(const instance of smart.instances.values()) ((instance as import('./smart-objects.js').SmartObjectInstance).replacesOccurrenceIds||[]).forEach(id=>out.add(occurrenceRegistryKey(id)));
  });
  return out;
}
