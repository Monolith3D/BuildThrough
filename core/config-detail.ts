import { CONFIG_DETAIL_DEFAULTS } from './config-detail-data.js';
import { configOptionCopyId, copyText } from './builder-copy.js';

const DIRECT_MATRIX_DETAIL_KEYS = new Set(['material', 'type', 'drive', 'belt', 'shortshaft', 'zmat', 'ztype']);

interface DetailOption { name:string;body:string }
interface DetailSpec { field:string;intro:string;choices:Record<string,DetailOption> }
type DetailLabels = { field?:string|undefined;option?:string|undefined };
const DETAIL_DEFAULTS=CONFIG_DETAIL_DEFAULTS as Record<string,DetailSpec>;

export function cfgDetail(key:string, value:unknown, labels:DetailLabels={}){
  const spec=DETAIL_DEFAULTS[key];
  if(!spec){
    const id=cfgDetailId(key, value);
    const field=labels.field || key;
    const option=labels.option || String(value);
    return {
      id,
      field:copyText(id, 'title', field),
      intro:copyText(id, 'intro', ''),
      option,
      body:copyText(id, 'body', ''),
      note:copyText(id, 'note', ''),
      fallback:{title:field, intro:'', body:'', note:''},
      generatedLabels:{field, option},
      decisionTreeLinked:true
    };
  }
  const option=spec.choices[String(value)];
  if(!option) return null;
  const id=cfgDetailId(key, value);
  const field=spec.field;
  return {
    id,
    field:copyText(id, 'title', field),
    intro:copyText(id, 'intro', spec.intro),
    option:labels.option || option.name,
    body:copyText(id, 'body', option.body),
    note:copyText(id, 'note', ''),
    fallback:{title:field, intro:spec.intro, body:option.body, note:''},
    generatedLabels:{field:labels.field || field, option:labels.option || option.name},
    decisionTreeLinked:DIRECT_MATRIX_DETAIL_KEYS.has(key)
  };
}

export function cfgDetailId(key:string, value:unknown){
  return configOptionCopyId(key, String(value));
}
