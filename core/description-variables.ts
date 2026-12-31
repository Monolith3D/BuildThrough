import { currentPage } from './state-guide.js';
import type { BuildPage } from './guide.js';
import { uniqueOccurrenceSlots } from './instance.js';
import { listPhrase, partTypeName } from './util.js';

function namedCounts(page: BuildPage, keys: readonly string[]) {
  const counts = new Map<string, number>();
  for (const key of keys) {
    const name = String(partTypeName(key) || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    if (name) counts.set(name, (counts.get(name) || 0) + page.guide.quantity(key));
  }
  return counts;
}

function tokenKeys(page: BuildPage, token: string, counted: boolean): readonly string[] | null {
  const t = token.trim().toLowerCase();
  if (t === 'parts' || t === 'moving') return page.about;
  if (t === 'new') return page.about.filter(key => !page.opens.includes(key));
  const atom = counted ? undefined : page.guide.guide.atoms.find(([, name]) => name.toLowerCase() === t);
  return atom ? page.guide.parts(atom[0]) : null;
}

export function resolveDescription(text: string, page: BuildPage | null = currentPage()): string {
  if (!page) return text;
  return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (match: string, rawToken: string) => {
    const counted = /^counted\s*:/i.test(rawToken), keys = tokenKeys(page, rawToken.replace(/^counted\s*:/i, ''), counted);
    if (!keys) return match;
    const counts = namedCounts(page, uniqueOccurrenceSlots(keys));
    return listPhrase(counted ? [...counts].map(([name, count]) => count + '× ' + name) : [...counts.keys()]) || match;
  });
}
