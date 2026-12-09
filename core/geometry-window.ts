import { at, must } from './checked.js';
import * as THREE from 'three';
export interface GeometryWindow {min:readonly number[];max:readonly number[]}
export function geometryWindow(source:THREE.BufferGeometry,placement:THREE.Matrix4,box:GeometryWindow):THREE.BufferGeometry{
  if(!source.hasAttribute('position'))return new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute([],3));
  const attributes=Object.entries(source.attributes),position=source.getAttribute('position'),index=source.getIndex();
  const output=new Map(attributes.map(([name])=>[name,[] as number[]]));
  type Vertex={point:number[];values:number[][]};
  const vertex=(i:number):Vertex=>{
    const p=new THREE.Vector3(position.getX(i),position.getY(i),position.getZ(i)).applyMatrix4(placement);
    return {point:p.toArray(),values:attributes.map(([,a])=>Array.from({length:a.itemSize},(_,c)=>a.getComponent(i,c)))};
  };
  const mix=(a:Vertex,b:Vertex,t:number):Vertex=>({point:a.point.map((n,i)=>n+((b.point[i]??0)-n)*t),values:a.values.map((values,k)=>values.map((n,i)=>n+((b.values[k]?.[i]??0)-n)*t))});
  const geometry=new THREE.BufferGeometry();let count=0;
  const triangles:WindowTriangle[]=[];
  const groups=source.groups.length?source.groups:[{start:0,count:index?.count??position.count,materialIndex:0}];
  for(const group of groups){
    const start=count;
    for(let at=group.start;at<group.start+group.count;at+=3){
      let polygon=[0,1,2].map(k=>vertex(index?index.getX(at+k):at+k));
      triangles.push({points:polygon.map(v=>new THREE.Vector3().fromArray(v.point)),material:group.materialIndex??0});
      for(let axis=0;axis<3&&polygon.length;axis++)for(const side of [0,1]){
        const plane=(side?box.max:box.min)[axis]??0,inside=(p:Vertex)=>side?(p.point[axis]??0)<=plane:(p.point[axis]??0)>=plane;
        const clipped:Vertex[]=[];
        for(let k=0;k<polygon.length;k++){
          const a=must(polygon[k],'required scene asset value'),b=must(polygon[(k+1)%polygon.length],'required scene asset value'),aIn=inside(a),bIn=inside(b);
          if(aIn)clipped.push(a);
          if(aIn!==bIn)clipped.push(mix(a,b,(plane-(a.point[axis]??0))/((b.point[axis]??0)-(a.point[axis]??0))));
        }
        polygon=clipped;
      }
      for(let k=1;k<polygon.length-1;k++)for(const v of [must(polygon[0],'required scene asset value'),must(polygon[k],'required scene asset value'),must(polygon[k+1],'required scene asset value')]){
        attributes.forEach(([name],i)=>must(output.get(name),'required scene asset value').push(...must(v.values[i],'required scene asset value')));count++;
      }
    }
    if(count>start)geometry.addGroup(start,count-start,group.materialIndex);
  }
  const inverse=placement.clone().invert(),normalMatrix=new THREE.Matrix3().setFromMatrix4(placement).transpose();
  windowSections(triangles,box,(points,normal,material)=>{
    const start=count,localNormal=normal.clone().applyMatrix3(normalMatrix).normalize();
    for(const point of points){
      const local=point.clone().applyMatrix4(inverse);
      attributes.forEach(([name,a])=>{
        const values=name==='position'?local.toArray():name==='normal'?localNormal.toArray():Array.from({length:a.itemSize},(_,c)=>a.getComponent(0,c));
        must(output.get(name),'window attribute').push(...values);
      });count++;
    }
    geometry.addGroup(start,count-start,material);
  });
  attributes.forEach(([name,a])=>geometry.setAttribute(name,new THREE.Float32BufferAttribute(must(output.get(name),'required scene asset value'),a.itemSize)));
  if(geometry.hasAttribute('normal'))geometry.normalizeNormals();
  geometry.computeBoundingBox();geometry.computeBoundingSphere();return geometry;
}

interface WindowTriangle {points:THREE.Vector3[];material:number}
interface SectionEdge {a:THREE.Vector3;b:THREE.Vector3;material:number}
const WINDOW_EPS=1e-7;
function windowSections(triangles:WindowTriangle[],box:GeometryWindow,emit:(points:THREE.Vector3[],normal:THREE.Vector3,material:number)=>void):void{
 const bounds=new THREE.Box3();for(const t of triangles)for(const p of t.points)bounds.expandByPoint(p);
 for(let axis=0;axis<3;axis++)for(const side of [0,1]){
  const plane=at(side?box.max:box.min,axis),u=(axis+1)%3,v=(axis+2)%3,normal=new THREE.Vector3().setComponent(axis,1);
  if(plane<=bounds.min.getComponent(axis)+WINDOW_EPS||plane>=bounds.max.getComponent(axis)-WINDOW_EPS)continue;
  const edges:SectionEdge[]=[],splits=[at(box.min,u),at(box.max,u)];
  for(const triangle of triangles){
   const hits:THREE.Vector3[]=[];
   for(let k=0;k<3;k++){
    const a=at(triangle.points,k),b=at(triangle.points,(k+1)%3),da=a.getComponent(axis)-plane,db=b.getComponent(axis)-plane;
    if(Math.abs(da)<=WINDOW_EPS&&!hits.some(p=>p.distanceToSquared(a)<WINDOW_EPS**2))hits.push(a.clone());
    if(da*db<0){const p=a.clone().lerp(b,da/(da-db));if(!hits.some(q=>q.distanceToSquared(p)<WINDOW_EPS**2))hits.push(p);}
   }
   if(hits.length!==2)continue;
   const n=at(triangle.points,1).clone().sub(at(triangle.points,0)).cross(at(triangle.points,2).clone().sub(at(triangle.points,0)));
   const tangent=normal.clone().cross(n);let a=at(hits,0),b=at(hits,1);
   if(b.clone().sub(a).dot(tangent)<0)[a,b]=[b,a];
   const du=b.getComponent(u)-a.getComponent(u);if(Math.abs(du)<WINDOW_EPS)continue;
   edges.push({a,b,material:triangle.material});splits.push(a.getComponent(u),b.getComponent(u));
   const dv=b.getComponent(v)-a.getComponent(v);
   if(Math.abs(dv)>WINDOW_EPS)for(const limit of [at(box.min,v),at(box.max,v)]){
    const t=(limit-a.getComponent(v))/dv;if(t>0&&t<1)splits.push(a.getComponent(u)+du*t);
   }
  }
  const us=[...new Set(splits.filter(n=>n>=at(box.min,u)&&n<=at(box.max,u)))].sort((a,b)=>a-b);
  const value=(edge:SectionEdge,x:number)=>edge.a.getComponent(v)+(edge.b.getComponent(v)-edge.a.getComponent(v))*(x-edge.a.getComponent(u))/(edge.b.getComponent(u)-edge.a.getComponent(u));
  for(let i=1;i<us.length;i++){
   const lo=at(us,i-1),hi=at(us,i);if(hi-lo<WINDOW_EPS)continue;const mid=(lo+hi)/2;
   const cross=edges.filter(e=>mid>Math.min(e.a.getComponent(u),e.b.getComponent(u))&&mid<Math.max(e.a.getComponent(u),e.b.getComponent(u))).sort((a,b)=>value(a,mid)-value(b,mid));
   if(cross.reduce((sum,e)=>sum+Math.sign(e.b.getComponent(u)-e.a.getComponent(u)),0))continue;
   let winding=0,lower:SectionEdge|undefined;
   for(const edge of cross){
    const was=winding;winding+=Math.sign(edge.b.getComponent(u)-edge.a.getComponent(u));
    if(!was&&winding)lower=edge;
    if(!was||winding||!lower)continue;
    if(Math.min(value(edge,mid),at(box.max,v))-Math.max(value(lower,mid),at(box.min,v))<WINDOW_EPS)continue;
    const point=(x:number,y:number)=>new THREE.Vector3().setComponent(axis,plane).setComponent(u,x).setComponent(v,y);
    const a=point(lo,Math.max(value(lower,lo),at(box.min,v))),b=point(hi,Math.max(value(lower,hi),at(box.min,v))),c=point(hi,Math.min(value(edge,hi),at(box.max,v))),d=point(lo,Math.min(value(edge,lo),at(box.max,v)));
    emit(side?[a,b,c,a,c,d]:[a,c,b,a,d,c],normal.clone().multiplyScalar(side?1:-1),lower.material);
   }
  }
 }
}
