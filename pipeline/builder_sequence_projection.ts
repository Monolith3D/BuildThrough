import { isObject } from '../server/json_value.ts';
import { copyObject, objectKeys, setKey } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;
const STEP_AUTHORING_FIELDS = ['internalWorkflow'];

function without(record: unknown, fields: string[]): unknown {
  if (!isObject(record) || !fields.some(f => Object.hasOwn(record, f))) return record;
  const trimmed = copyObject(record);
  for (const field of fields) delete trimmed[field];
  return trimmed;
}

const hasGroundReason = (v: unknown): boolean => isObject(v) && isObject(v.ground) && Object.hasOwn(v.ground, 'reason');

function viewsWithoutReasons(views: unknown): unknown {
  if (!isObject(views) || !objectKeys(views).some(k => hasGroundReason(views[k]))) return views;
  const out: Dict = {};
  for (const key of objectKeys(views)) {
    const view = views[key];
    setKey(out, key, hasGroundReason(view) ? Object.assign(copyObject(view as Dict), { ground: without((view as Dict).ground, ['reason']) }) : view);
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
    (out as Dict).cover = Object.assign(copyObject(cover), { views: coverViews });
  }
  return out;
}

export function projectSequenceDoc(document: unknown): unknown {
  if (!isObject(document) || !isObject(document.seq)) return document;
  const seq = copyObject(document.seq);
  if (Array.isArray(seq.steps)) seq.steps = seq.steps.map(projectStep);
  return Object.assign(copyObject(document), { seq });
}
