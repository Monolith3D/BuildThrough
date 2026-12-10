export function readStl(bytes:ArrayBuffer):Float32Array{
  const view=new DataView(bytes);
  const head=new TextDecoder().decode(new Uint8Array(bytes,0,Math.min(bytes.byteLength,512)));
  const count=bytes.byteLength>=84?view.getUint32(80,true):0;
  if(bytes.byteLength>=84&&84+count*50===bytes.byteLength){
    const out=new Float32Array(count*9);
    for(let t=0;t<count;t++) for(let k=0;k<9;k++) out[t*9+k]=view.getFloat32(84+t*50+12+k*4,true);
    return out;
  }
  if(!/^\s*solid/.test(head)) throw new Error('not an STL file');
  const values=[...new TextDecoder().decode(bytes).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].flatMap(match=>[Number(match[1]),Number(match[2]),Number(match[3])]);
  if(values.length%9||values.some(value=>!Number.isFinite(value))) throw new Error('the STL text has a broken triangle');
  return Float32Array.from(values);
}

export function stretchTriangles(triangles:Float32Array,axis:number,cuts:readonly number[],deltaMm:number):Float32Array{
  if(!cuts.length) throw new Error('a stretch needs at least one cut');
  if(cuts.some((cut,k)=>k>0&&cut<=(cuts[k-1] as number))) throw new Error('the cuts must ascend');
  const share=deltaMm/cuts.length;
  if(share<0){
    const along=new Set<number>();
    for(let i=axis;i<triangles.length;i+=3) along.add(triangles[i] as number);
    const sorted=[...along].sort((a,b)=>a-b);
    for(const cut of cuts){
      const below=sorted.filter(value=>value<cut).pop(), above=sorted.find(value=>value>cut);
      if(below!==undefined&&above!==undefined&&above-below< -share-1e-6) throw new Error(`a constant section at ${cut} mm is ${(above-below).toFixed(3)} mm long and cannot shorten by ${(-share).toFixed(3)} mm`);
    }
  }
  const out=Float32Array.from(triangles);
  for(let i=axis;i<out.length;i+=3){
    const value=out[i] as number;
    let region=0;
    while(region<cuts.length&&value>(cuts[region] as number)) region++;
    out[i]=value+region*share;
  }
  return out;
}

export function writeStl(triangles:Float32Array,header=''):Uint8Array{
  const count=triangles.length/9;
  const bytes=new Uint8Array(84+count*50), view=new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode(header.slice(0,80)));
  view.setUint32(80,count,true);
  for(let t=0;t<count;t++){
    const p=(k:number)=>triangles[t*9+k] as number;
    const ux=p(3)-p(0), uy=p(4)-p(1), uz=p(5)-p(2), vx=p(6)-p(0), vy=p(7)-p(1), vz=p(8)-p(2);
    let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    const length=Math.hypot(nx,ny,nz)||1;
    nx/=length; ny/=length; nz/=length;
    const at=84+t*50;
    view.setFloat32(at,nx,true); view.setFloat32(at+4,ny,true); view.setFloat32(at+8,nz,true);
    for(let k=0;k<9;k++) view.setFloat32(at+12+k*4,p(k),true);
  }
  return bytes;
}

export function stlExtent(triangles:Float32Array):[number,number][]{
  const out:[number,number][]=[[Infinity,-Infinity],[Infinity,-Infinity],[Infinity,-Infinity]];
  for(let i=0;i<triangles.length;i++){ const range=out[i%3] as [number,number], value=triangles[i] as number; if(value<range[0]) range[0]=value; if(value>range[1]) range[1]=value; }
  return out;
}
