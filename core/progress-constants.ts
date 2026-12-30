import { staticBundleId } from './data-transport.js';
import { projectPaths } from './builder-route.js';

export const PROG_KEY='monolith_builder_progress_v2', PROG_V=3;

export function isBuilderDeploy(){
  try{
    return staticBundleId() !== null || projectPaths() || (new URLSearchParams(location.search).get('builder')==='1') || /(^|\/)builder\.html$/i.test(location.pathname);
  }catch(_){ return false; }
}
