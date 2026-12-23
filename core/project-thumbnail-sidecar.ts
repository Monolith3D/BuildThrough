import { bundleLacksData, runtimeResourceURL } from './data-transport.ts';
import { PROJECT_THUMBNAIL_NAME } from './project-card-record.ts';
export { cardRecordProves } from './project-card-record.ts';

export function thumbnailUrl(base:string, rev:unknown):string{
  const root=String(base||'').replace(/\/?$/, '/');
  const path=root+PROJECT_THUMBNAIL_NAME;
  if(bundleLacksData(path)) return '';
  const key=Number(rev);
  return runtimeResourceURL(path+'?v='+encodeURIComponent(String(Number.isFinite(key)?key:0)));
}
