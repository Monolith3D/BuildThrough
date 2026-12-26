export const PROG_KEY='monolith_builder_progress_v2', PROG_V=3;

export function isBuilderDeploy(){
  try{
    return (new URLSearchParams(location.search).get('builder')==='1') || /(^|\/)builder\.html$/i.test(location.pathname);
  }catch(_){ return false; }
}
