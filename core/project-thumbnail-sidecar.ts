import { runtimeResourceURL } from './data-transport.js';
import { PROJECT_THUMBNAIL_NAME } from './project-card-record.js';
export { cardRecordProves } from './project-card-record.js';

export function thumbnailUrl(base:string, rev:unknown):string{
  const root=String(base||'').replace(/\/?$/, '/');
  const key=Number(rev);
  return runtimeResourceURL(root+PROJECT_THUMBNAIL_NAME+'?v='+encodeURIComponent(String(Number.isFinite(key)?key:0)));
}
