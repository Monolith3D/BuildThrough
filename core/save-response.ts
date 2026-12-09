interface LoadResponse { ok:boolean; doc:unknown; error:string; sourceHash:unknown }

export function loadResponse(value:unknown):LoadResponse{
  if(!value||typeof value!=='object') return {ok:false,doc:null,error:'',sourceHash:undefined};
  return {
    ok:'ok' in value&&!!value.ok,
    doc:'doc' in value?value.doc:null,
    error:'error' in value?String(value.error||''):'',
    sourceHash:'sourceHash' in value?value.sourceHash:undefined
  };
}
