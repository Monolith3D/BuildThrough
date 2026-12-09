// Exercise the production Node adapter against a disposable registry and data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import { at, must } from './checked.js';

// What this test reads from the copied adapter (scripts/cart_stations_node.ts) and from the
// wrapped carts module written below, which re-exports core/carts.js plus `installedModel`.
interface NodeAdapter { installCartStationsForDataset(dataset:string):boolean }
type WrappedCarts=typeof import('./carts.js') & { installedModel:import('./carts.js').CartBuildModel|null };

test('Node cart input content identity',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'builder-cart-inputs-'));
  const stamp=new Date('2020-01-01T00:00:00Z');
  const write=(name:string,value:unknown)=>{
    const target=path.join(root,name);
    fs.writeFileSync(target,JSON.stringify(value));
    fs.utimesSync(target,stamp,stamp);
  };
  try{
    fs.mkdirSync(path.join(root,'scripts'));
    fs.mkdirSync(path.join(root,'core'));
    write('package.json',{type:'module'});
    write('core/datasets.registry.json',{datasets:{sample:{manifest:'manifest.json',matrix:'matrix.json'}}});
    fs.copyFileSync(new URL('../scripts/cart_stations_node.ts',import.meta.url),path.join(root,'scripts/cart_stations_node.ts'));
    fs.mkdirSync(path.join(root,'server'),{recursive:true});
    // The registry reader and the location owner it asks, which import nothing else of the checkout.
    for(const name of ['server/dataset_documents.ts','server/project_files.ts','core/dataset-schema.ts'])
      fs.copyFileSync(new URL('../'+name,import.meta.url),path.join(root,name));
    const cartsUrl=new URL('./carts.js',import.meta.url).href;
    fs.writeFileSync(path.join(root,'core/carts.js'),
      `export * from ${JSON.stringify(cartsUrl)};
       import * as actual from ${JSON.stringify(cartsUrl)};
       export let installedModel=null;
       export function setCartBuildModel(model){installedModel=model;actual.setCartBuildModel(model);}`);
    // The adapter's other Builder imports are the real modules.
    for(const name of ['stage-timeline.js','playback-bundles.js','state-model.js'])
      fs.writeFileSync(path.join(root,'core',name),`export * from ${JSON.stringify(new URL('./'+name,import.meta.url).href)};`);
    const adapter=await import(pathToFileURL(path.join(root,'scripts/cart_stations_node.ts')).href) as NodeAdapter;
    const carts=await import(pathToFileURL(path.join(root,'core/carts.js')).href) as WrappedCarts;
    const manifest=(station:string)=>({fixture:{parts:[{occId:'o',rel:[station+':1','Part:1']}]}});
    const matrix={axes:[{id:'drive',values:[{code:'a'},{code:'b'}]}],rows:[
      {id:'part',kind:'part',occurrences:['o'],cells:{drive:{a:'in',b:'out'}}},
    ]};
    write('manifest.json',manifest('Front'));
    write('matrix.json',matrix);
    assert.equal(adapter.installCartStationsForDataset('sample'),true);
    assert.equal(must(carts.cartStationResolver(),'cart station resolver')('o'),'Front');
    const originalResolver=carts.cartStationResolver(), originalModel=carts.installedModel;
    const originalBits=Array.from(must(originalModel,'installed build model').occurrence('occ|o'));
    const manifestStat=fs.statSync(path.join(root,'manifest.json')), matrixStat=fs.statSync(path.join(root,'matrix.json'));
    adapter.installCartStationsForDataset('sample');
    assert.equal(carts.cartStationResolver(),originalResolver,'unchanged content reuses its resolver');
    assert.equal(carts.installedModel,originalModel,'unchanged content reuses its build model');
    write('manifest.json',manifest('Other'));
    at(matrix.rows,0).cells.drive={a:'out',b:'in'};
    write('matrix.json',matrix);
    for(const [name,stat] of [['manifest.json',manifestStat],['matrix.json',matrixStat]] as [string,import('node:fs').Stats][]){
      const current=fs.statSync(path.join(root,name));
      assert.equal(current.size,stat.size);
      assert.equal(current.mtimeMs,stat.mtimeMs);
    }
    adapter.installCartStationsForDataset('sample');
    assert.equal(must(carts.cartStationResolver(),'cart station resolver')('o'),'Other','equal-size replacement with preserved mtime is read');
    assert.notDeepEqual(Array.from(must(carts.installedModel,'installed build model').occurrence('occ|o')),originalBits,'configuration admission follows changed bytes');
    fs.unlinkSync(path.join(root,'manifest.json'));
    fs.unlinkSync(path.join(root,'matrix.json'));
    assert.equal(adapter.installCartStationsForDataset('sample'),false);
    assert.equal(carts.cartStationResolver(),null);
    assert.equal(carts.installedModel,null);
  }finally{
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('builder-cart-inputs-'));
    fs.rmSync(root,{recursive:true,force:true});
  }
});
