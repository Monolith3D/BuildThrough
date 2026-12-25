import { projectLabels } from './datasets.js';
import { MEMBER_JOIN } from './member-ids.js';
import { THEME } from './theme.js';

function hyphenated(value:string){
  return value.replace(/[^A-Za-z0-9_+]+/g,'-').replace(/-+/g,'-').replace(/^-|-$/g,'');
}

export function themePrefixed(name:string,prefix=THEME.prefix):boolean{
  return !!prefix&&name.toLowerCase().startsWith(prefix.toLowerCase())&&!/\w/.test(name.charAt(prefix.length));
}

export function projectFileName(project:string,labels:Readonly<Record<string,string>>=projectLabels(),prefix=THEME.prefix):string{
  const label=String(labels[project]||project||'').trim();
  return hyphenated(themePrefixed(label,prefix)?label.slice(prefix.length):label);
}

export function buildFileStem(project:string,code:string,labels:Readonly<Record<string,string>>=projectLabels(),prefix=THEME.prefix):string{
  const members=String(project||'').split(MEMBER_JOIN).map(member=>projectFileName(member.trim(),labels,prefix)).filter(Boolean);
  return [prefix,members.join(MEMBER_JOIN),hyphenated(String(code||'').trim())].filter(Boolean).join('-');
}
