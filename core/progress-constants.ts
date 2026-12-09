export const PROG_KEY='monolith_builder_progress_v2', PROG_V=3;
export const PROGRESS_STORAGE:'session'|'local'='session';
export const BUNDLE_VERSION='2026-09-11a';

export function isBuilderDeploy(){
  try{
    return (new URLSearchParams(location.search).get('builder')==='1') || /(^|\/)builder\.html$/i.test(location.pathname);
  }catch(_){ return false; }
}
