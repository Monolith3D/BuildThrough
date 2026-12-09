import { configureSceneDocValid } from './configure-document.js';
import type { ConfigureSceneDocument } from './configure-document.js';
import { fetchData, jsonSourceHash, staticBundleId } from './data-transport.js';

const NULL_HASH='74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b';

export async function fetchConfigureScene(dataset:string,manifest:unknown,matrix:unknown):Promise<ConfigureSceneDocument|null>{
  const [manifestHash,matrixHash]=await Promise.all([jsonSourceHash(manifest),matrix===null?Promise.resolve(NULL_HASH):jsonSourceHash(matrix)]);
  if(!manifestHash||!matrixHash) return null;
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),30000);
  try{
    const response=staticBundleId()
      ? await fetchData('variants/_configure/'+encodeURIComponent(dataset)+'.json',(path,init)=>fetch(path,{...init,signal:controller.signal}))
      : await fetch('/load-configure?dataset='+encodeURIComponent(dataset),{cache:'no-store',signal:controller.signal});
    if(!response.ok) return null;
    const payload:unknown=await response.json();
    const scene=staticBundleId()?payload:payload&&typeof payload==='object'&&'doc' in payload?payload.doc:null;
    if(scene===null) return null;
    if(!configureSceneDocValid(scene)||scene.dataset!==dataset) throw new Error('The assembled preview is invalid. Reload Builder to try again.');
    if(scene.sourceHashes.manifest!==manifestHash||scene.sourceHashes.matrix!==matrixHash)
      throw new Error('The assembly changed while loading. Reload Builder before continuing.');
    return scene;
  }catch(error){
    if(controller.signal.aborted||error instanceof TypeError) return null;
    throw error;
  }finally{clearTimeout(timer);}
}
