import { BUILDER_DOCS_STATE, beginBuilderCopyLoad, setBuilderDocs } from './state-builder-docs.js';
import { PROJECT_STATE } from './state-project.js';
import { loadManagedBuilderDoc } from './doc-loader.js';
import type { ManagedDocLoadStatus } from './doc-loader.js';
import { MATRIX_STATE } from './state-matrix.js';
import { bundleLacksData, fetchData } from './data-transport.js';
import { THEME } from './theme.js';

type BuilderCopyField = 'title' | 'intro' | 'body' | 'note';
export interface BuilderCopyRecord {
  title?: string;
  intro?: string;
  body?: string;
  note?: string;
  items?: unknown
}
export interface BuilderCopyDocument { version: number; _rev: number; records: Record<string, BuilderCopyRecord> }
export type BuilderCopyLoadStatus = ManagedDocLoadStatus;

const DEFAULT_COPY: Readonly<Record<string, Partial<Record<BuilderCopyField, string>>>> = {
  'builder.introduction.deeper': { title: 'Deeper' },
  'builder.tile.introduction': { title: 'Introduction', note: 'What it is, and which build fits' },
  'builder.tile.guide': { title: 'Guided setup', note: 'No answers assumed' },
  'builder.tile.configure': { title: 'Configure your build', note: 'Review selected options' },
  'builder.tile.prepare': { title: 'Download', note: 'Files, BOM & your config' },
  'builder.tile.withheld-path': { title: 'Assembly guide', note: 'This build has no assembly guide' },
  'builder.page.configure': { intro: 'Start by configuring your build. Your choices generate the stages, the files and the BOM.' },
  'builder.page.assemble': { intro: 'Pick a stage to preview. Each tile plays that part of the build.' },
  'builder.page.download-bom': { intro: 'The parts list for your selected configuration.' },
  'builder.page.bom-first': { intro: 'Review your parts list in Download first. The stages open after it.' },
  'builder.page.download-first': { intro: 'Download your package first: the files, the BOM and your configuration. The stages open after it.' },
};

const copyDocValid = (doc: unknown): doc is BuilderCopyDocument => !!doc && typeof doc === 'object' && !!(doc as Partial<BuilderCopyDocument>).records && typeof (doc as Partial<BuilderCopyDocument>).records === 'object';

export async function loadBuilderCopy() {
  const load = beginBuilderCopyLoad();
  const dataset = PROJECT_STATE.DS;
  const prior = JSON.stringify(BUILDER_DOCS_STATE.BUILDER_COPY);
  const ds = dataset?.seq || '';
  const owns = () => load.current() && dataset === PROJECT_STATE.DS && ds === String(PROJECT_STATE.DS?.seq || '') && prior === JSON.stringify(BUILDER_DOCS_STATE.BUILDER_COPY);
  const status = await loadManagedBuilderDoc({
    apiUrl: '/load-builder-copy?dataset=' + encodeURIComponent(ds),
    staticPath: ds ? 'variants/_builder_copy/' + encodeURIComponent(ds) + '.json' : null,
    apiLabel: 'load-builder-copy', staticLabel: 'builder copy file', invalidDetail: 'builder copy data had an invalid shape',
    owns, valid: copyDocValid, skeleton: () => ({ version: 1, _rev: 0, records: {} }),
    current: () => BUILDER_DOCS_STATE.BUILDER_COPY,
    setDoc: doc => setBuilderDocs('BUILDER_COPY', doc),
    setStatus: status => setBuilderDocs('_builderCopyLoadStatus', status),
    onApiError: e => { if (owns()) setBuilderDocs('builderCopyLoadError', e); },
  });
  const combination = MATRIX_STATE.MAT?.combination;
  const current = BUILDER_DOCS_STATE.BUILDER_COPY;
  if (combination && current) {
    const records = {...current.records};
    for (const member of combination.members) {
      if (member.id === PROJECT_STATE.projKey) continue;
      const path = 'variants/_builder_copy/' + encodeURIComponent(member.id) + '.json';
      if (bundleLacksData(path)) continue;
      const response = await fetchData(path);
      if (!response.ok) continue;
      const doc: unknown = await response.json();
      if (!copyDocValid(doc)) continue;
      for (const axis of member.matrix.axes) for (const v of axis.values) {
        const copy = doc.records[configOptionCopyId(axis.id,v.code)];
        if (copy) records[configOptionCopyId(combination.field(member.id + '.' + axis.id),v.code)] = copy;
      }
    }
    if (load.current() && current === BUILDER_DOCS_STATE.BUILDER_COPY) setBuilderDocs('BUILDER_COPY',{...current,records});
  }
  return status;
}

export function copyText(id: string, field: BuilderCopyField, fallback = '') {
  const rec = BUILDER_DOCS_STATE.BUILDER_COPY?.records?.[id];
  const v = rec && typeof rec === 'object' ? rec[field] : undefined;
  return typeof v === 'string' && v.trim() ? v : THEME.copy[id]?.[field] || fallback || DEFAULT_COPY[id]?.[field] || '';
}

export const configOptionCopyId = (axisId: string, valueCode: string) => 'config.option.' + String(axisId) + '.' + String(valueCode);
