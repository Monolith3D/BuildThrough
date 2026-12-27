export function displayMaterialName(value: unknown){
  return String(value||'')
    .trim()
    .replace(/_/g, ' ')
    .replace(/\s+-\s*|-\s+/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonicalMaterialKey(value: unknown){
  return displayMaterialName(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const sigs = new Map<string, string>();
export function materialSigFromName(value: unknown): string {
  const name = String(value || ''), known = sigs.get(name);
  if (known !== undefined) return known;
  const key = canonicalMaterialKey(name), sig = key && 'n:' + key;
  sigs.set(name, sig);
  return sig;
}
