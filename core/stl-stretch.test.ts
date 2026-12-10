// The made-to-length printed straight (core/stl-stretch.ts): a part cut at its constant sections and stretched keeps
// every feature's shape, moves each region by its share, refuses a shortening that would close a section, and
// round-trips through a binary STL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStl, stlExtent, stretchTriangles, writeStl } from './stl-stretch.js';

function bar():Float32Array{
  const quad=(y0:number,y1:number,x:number)=>[x,y0,0, x,y1,0, x,y1,5, x,y0,0, x,y1,5, x,y0,5];
  return Float32Array.from([...quad(0,40,0),...quad(40,50,0),...quad(50,100,0),...quad(0,40,3),...quad(40,50,3),...quad(50,100,3)]);
}

test('each region moves by its share and the sections across the cuts take up the growth',()=>{
  const out=stretchTriangles(bar(),1,[20,70],30);
  const ys=[...new Set([...out].filter((_,i)=>i%3===1))].sort((a,b)=>a-b);
  assert.deepEqual(ys,[0,55,65,130],'the 40..50 feature moved by one share (15), the far end by two (30)');
  assert.deepEqual(stlExtent(out)[1],[0,130]);
});

test('a shortening that would close a constant section is refused, one that fits is made',()=>{
  assert.throws(()=>stretchTriangles(bar(),1,[20,70],-90),/cannot shorten/);
  const out=stretchTriangles(bar(),1,[20,70],-20);
  assert.deepEqual(stlExtent(out)[1],[0,80]);
});

test('a binary STL round-trips',()=>{
  const tri=stretchTriangles(bar(),1,[20,70],10);
  const bytes=writeStl(tri,'test');
  assert.equal(bytes.length,84+tri.length/9*50);
  assert.deepEqual([...readStl(bytes.slice().buffer)],[...tri]);
});

test('an ASCII STL is read',()=>{
  const text='solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid x\n';
  assert.deepEqual([...readStl(new TextEncoder().encode(text).buffer)],[0,0,0,1,0,0,0,1,0]);
});
