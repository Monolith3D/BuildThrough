interface CatalogueLink { label: string; url: string }
interface CatalogueOffer extends CatalogueLink { region?: string; variant?: string; packSize?: string }
interface CatalogueResource extends CatalogueLink { kind?: string }
export interface CatalogueRecord {
  id: string;
  kind: 'part' | 'product';
  name: string;
  description?: string;
  specification?: string;
  notes?: string[];
  offers: CatalogueOffer[];
  githubSources: CatalogueLink[];
  resources: CatalogueResource[];
  images?: CatalogueLink[];
}
export interface CatalogueSnapshot {
  schema: 1;
  revision: string;
  publishedAt: string;
  records: CatalogueRecord[];
  bindings: { projectId: string; componentId?: string; kitId?: string; catalogueId: string }[];
}

function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected catalogue object');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(k => !keys.includes(k))) throw new Error('Unexpected catalogue field');
  return row;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 50000) throw new Error('Invalid catalogue text');
  return value;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 100000) throw new Error('Invalid catalogue list');
  return value;
}
const optionalText = (row: Record<string, unknown>, keys: string[]) => {
  for (const k of keys) if (row[k] !== undefined) text(row[k]);
};
function link(value: unknown, extra: string[] = []): void {
  const row = object(value, ['label', 'url', ...extra]);
  text(row.label);
  const url = new URL(text(row.url));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid catalogue URL');
  optionalText(row, extra);
}

export function parseCatalogue(value: unknown): CatalogueSnapshot {
  const doc = object(value, ['schema', 'revision', 'publishedAt', 'records', 'bindings']);
  if (doc.schema !== 1) throw new Error('Unsupported catalogue schema');
  text(doc.revision);
  if (!Number.isFinite(Date.parse(text(doc.publishedAt)))) throw new Error('Invalid publication date');
  const ids = new Set<string>();
  for (const item of list(doc.records)) {
    const row = object(item, ['id', 'kind', 'name', 'description', 'specification', 'notes', 'offers', 'githubSources', 'resources', 'images']);
    const id = text(row.id);
    if (ids.has(id)) throw new Error('Duplicate catalogue ID');
    ids.add(id);
    if (row.kind !== 'part' && row.kind !== 'product') throw new Error('Invalid catalogue kind');
    text(row.name);
    optionalText(row, ['description', 'specification']);
    if (row.notes !== undefined) list(row.notes).forEach(text);
    list(row.offers).forEach(v => link(v, ['region', 'variant', 'packSize']));
    list(row.githubSources).forEach(v => link(v));
    list(row.resources).forEach(v => link(v, ['kind']));
    if (row.images !== undefined) list(row.images).forEach(v => link(v));
  }
  const keys = new Set<string>();
  for (const item of list(doc.bindings)) {
    const row = object(item, ['projectId', 'componentId', 'kitId', 'catalogueId']);
    text(row.projectId);
    if (!ids.has(text(row.catalogueId))) throw new Error('Unresolved catalogue binding');
    if ((row.componentId === undefined) === (row.kitId === undefined)) throw new Error('Binding needs exactly one native identity');
    optionalText(row, ['componentId', 'kitId']);
    if (row.kitId !== undefined && !(doc.records as CatalogueRecord[]).some(r => r.id === row.catalogueId && r.kind === 'product')) throw new Error('Kit bindings must target a product');
    const key = JSON.stringify([row.projectId, row.componentId ?? null, row.kitId ?? null]);
    if (keys.has(key)) throw new Error('Ambiguous catalogue binding');
    keys.add(key);
  }
  return value as CatalogueSnapshot;
}

export function catalogueDetail(snapshot: CatalogueSnapshot | null, projectId: string, row: { componentId?: string; geomId?: string; kit?: { id: string } }): CatalogueRecord | null {
  if (!snapshot) return null;
  const binding = snapshot.bindings.find(b => b.projectId === projectId && (row.kit ? b.kitId === row.kit.id : Boolean(row.componentId) && b.componentId === row.componentId));
  return binding ? snapshot.records.find(r => r.id === binding.catalogueId) ?? null : null;
}
