import { configOptionCopyId, copyText } from './builder-copy.ts';

type DetailLabels = { field?: string | undefined; option?: string | undefined };

export function cfgDetail(key: string, value: unknown, labels: DetailLabels = {}) {
  const id = cfgDetailId(key, value);
  const field = labels.field || key;
  const option = labels.option || String(value);
  return {
    id, field: copyText(id, 'title', field), intro: copyText(id, 'intro', ''), option,
    body: copyText(id, 'body', ''), note: copyText(id, 'note', ''),
    fallback: { title: field, intro: '', body: '', note: '' }, generatedLabels: { field, option }, decisionTreeLinked: true,
  };
}

export const cfgDetailId = (key: string, value: unknown) => configOptionCopyId(key, String(value));
