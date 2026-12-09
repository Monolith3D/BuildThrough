import { isObject } from '../server/json_value.ts';
import { copyObject, objectKeys, setKey } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;

const STEP_AUTHORING_FIELDS = ['internalWorkflow'];

function without(record: unknown, fields: string[]): unknown {
  if (!isObject(record) || !fields.some(field => Object.hasOwn(record, field))) return record;
  const trimmed = copyObject(record);
  for (const field of fields) delete trimmed[field];
  return trimmed;
}

function hasGroundReason(view: unknown): boolean { return isObject(view) && isObject(view.ground) && Object.hasOwn(view.ground, 'reason'); }

function viewsWithoutReasons(views: unknown): unknown {
  if (!isObject(views) || !objectKeys(views).some(key => hasGroundReason(views[key]))) return views;
  const out: Dict = {};
  for (const key of objectKeys(views)) {
    const view = views[key];
    const ground = isObject(view) ? view.ground : null;
    if (isObject(view) && isObject(ground) && Object.hasOwn(ground, 'reason')) {
      const trimmed = copyObject(view);
      trimmed.ground = without(ground, ['reason']);
      setKey(out, key, trimmed);
    } else setKey(out, key, view);
  }
  return out;
}

function projectStep(step: unknown): unknown {
  let out = without(step, STEP_AUTHORING_FIELDS);
  if (!isObject(out)) return out;
  const views = viewsWithoutReasons(out.views);
  if (views !== out.views) {
    out = out === step ? copyObject(out) : out;
    (out as Dict).views = views;
  }
  const cover = (out as Dict).cover;
  const coverViews = isObject(cover) ? viewsWithoutReasons(cover.views) : null;
  if (isObject(cover) && coverViews !== cover.views) {
    out = out === step ? copyObject(out as Dict) : out;
    const trimmed = copyObject(cover);
    trimmed.views = coverViews;
    (out as Dict).cover = trimmed;
  }
  return out;
}

export function projectSequenceDoc(document: unknown): unknown {
  if (!isObject(document)) return document;
  const sequence = document.seq;
  if (!isObject(sequence)) return document;
  const projectedSequence = copyObject(sequence);
  const steps = projectedSequence.steps;
  if (Array.isArray(steps)) projectedSequence.steps = steps.map(projectStep);
  const projected = copyObject(document);
  projected.seq = projectedSequence;
  return projected;
}
