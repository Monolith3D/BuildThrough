import { at } from '../../server/checked.ts';
import assert from 'node:assert/strict';import {test} from 'node:test';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {cadSourceOccurrences,nativeCadLibraryIndexPath,readNativeCadLibrarySources,type NativeCadLibrarySource} from '../../server/cad_source_identity.ts';
const fingerprint='a'.repeat(64),sha256='b'.repeat(64);
const body={bodyIndex:0,bodyToken:'native-body',fingerprint};
const library:NativeCadLibrarySource={qualified:true,lineage:'owner-lineage',version:7,componentId:'native-component',station:'native_owner_component',row:'native-component',sha256,bodies:[body]};
const native=(rows=['Shared'])=>({components:{render:{bodies:[{token:body.bodyToken,geomFingerprint:fingerprint}]}},occurrences:{one:{componentId:'render',path:rows.length===1?'Part:1':'station+Part:1',m:[1,0,0,0]},two:{componentId:'render',path:rows.length===1?'Part:2':'station+Part:2',m:[1,0,0,30]}},sources:rows.map(row=>({station:'station',row,importer:'fusion_sync/configured-v1',parts:['Part:1','Part:2'].map(nativePath=>({source:{...body,path:nativePath,lineage:library.lineage,libraryVersion:library.version,componentId:library.componentId}}))}))});
test('qualified complete native geometry resolves repeated placements without changing their captured matrices',()=>{
 const identity=native(),before=structuredClone(identity),resolved=cadSourceOccurrences(identity,[library]);
 assert.deepEqual(resolved.one,{station:library.station,row:library.row,path:'qualified-native-component',version:7,sha256});assert.deepEqual(resolved.two,resolved.one);assert.deepEqual(identity,before);
});
test('configured row membership uses the same runtime paths the importer persists',()=>{
 assert.equal(Object.keys(cadSourceOccurrences(native(['2WD','AWD']),[library])).length,2);
});
test('different native source lineages and versions never collapse on a reused component ID',()=>{
 for(const patch of [{lineage:'other-owner'},{version:8},{componentId:'other-component'}])assert.deepEqual(cadSourceOccurrences(native(),[{...library,...patch}]),{});
});
test('a compound source must match every native body rather than its first material/body',()=>{
 const identity=native(),second={bodyIndex:1,bodyToken:'second',fingerprint:'c'.repeat(64)};
 identity.components.render.bodies.push({token:second.bodyToken,geomFingerprint:second.fingerprint});
 for(const row of identity.sources)for(const part of row.parts.slice())row.parts.push({source:{...part.source,...second}});
 assert.deepEqual(cadSourceOccurrences(identity,[library]),{});
 assert.equal(Object.keys(cadSourceOccurrences(identity,[{...library,bodies:[body,second]}])).length,2);
});
test('stale captured render bodies and stale qualified exports remain missing CAD',()=>{
 const changed=native();at(changed.components.render.bodies, 0).geomFingerprint='d'.repeat(64);assert.deepEqual(cadSourceOccurrences(changed,[library]),{});
 assert.deepEqual(cadSourceOccurrences(native(),[{...library,bodies:[{...body,fingerprint:'e'.repeat(64)}]}]),{});
});
test('conflicting native owners across configured rows remain ambiguous',()=>{
 const identity=native(['2WD','AWD']);at(at(identity.sources, 1).parts, 0).source.lineage='other-owner';
 const resolved=cadSourceOccurrences(identity,[library]);assert.equal(resolved.one,undefined);assert.ok(resolved.two);
});
test('conflicting definitions cannot be restored by a third duplicate entry',()=>{
 assert.deepEqual(cadSourceOccurrences(native(),[library,{...library,sha256:'c'.repeat(64)},library]),{});
});
test('existing station and capture references retain their exact resolution',()=>{
 const identity={...native(),occurrences:{one:{station:'legacy',row:'legacy-row',path:'legacy-path',corner:'rear'},two:{componentId:'render',path:'Part:2'}},printerIdentity:{capture:{two:['printer|row|corner|source+part']}}};
 assert.deepEqual(cadSourceOccurrences(identity,[library]),{one:{station:'legacy',row:'legacy-row',path:'legacy-path',corner:'rear'},two:{station:'printer',row:'row',path:'source+part',corner:'corner'}});
});
test('only native configured captures depend on the qualified library cache',()=>{
 assert.equal(nativeCadLibraryIndexPath({sources:[{station:'legacy',version:7}]},'/cache'),null);
 assert.equal(nativeCadLibraryIndexPath(native(),'/cache'),path.join('/cache','native-library-sources.json'));
});
test('malformed or incomplete cache declarations cannot qualify geometry',()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'native-cad-index-')),file=path.join(folder,'index.json');
 try{
  fs.writeFileSync(file,JSON.stringify({schema:'studio-native-cad-library-sources-v1',sources:[null,library,{...library,qualified:false},{...library,station:'../escape'},{...library,version:true},{...library,bodies:[]}]}));assert.deepEqual(readNativeCadLibrarySources(file),[library]);
  fs.writeFileSync(file,'{broken');assert.deepEqual(readNativeCadLibrarySources(file),[]);
 }finally{fs.rmSync(file);fs.rmdirSync(folder);}
});
