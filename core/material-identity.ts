export function displayMaterialName(value: unknown){
  return String(value||'')
    .trim()
    .replace(/_/g, ' ')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonicalMaterialKey(value: unknown){
  return displayMaterialName(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function materialSigFromName(value: unknown){
  const key=canonicalMaterialKey(value);
  return key ? 'n:'+key : '';
}

export function legacyMaterialSigs(value: unknown){
  const raw=String(value||'').trim();
  const display=displayMaterialName(raw);
  const out=new Set<string>();
  if(raw) out.add('n:'+raw);
  if(display) out.add('n:'+display);
  if(raw) out.add('n:'+raw.replace(/_/g,' '));
  const sig=materialSigFromName(raw);
  if(sig) out.delete(sig);
  return [...out].filter(Boolean);
}
