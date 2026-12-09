// NOTICE lists the third-party code and assets of the repository and of a packaged Builder. The
// About page (builder/about-surface.ts) lists the same projects inside the Builder. These tests fail
// when a project, its licence, version, source or licence text, a vendored licence file, an embedded
// component or a runtime dependency is missing from NOTICE, or is named only in another entry, and when
// the licence file a packaged Builder ships lacks the notices of the components a bundle embeds.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { must } from '../core/checked.js';
import * as packager from '../pipeline/package_builder_deploy.ts';

const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');
const notice=read('../NOTICE');
const about=await import('./about-surface.js');
const kernel=await import('../core/step-assembly/kernel.js');

/** NOTICE's entries: a heading line at the left margin and the indented lines under it. */
function noticeEntries(text:string):Array<{ head:string; body:string }>{
  const entries:Array<{ head:string; body:string }>=[];
  for(const line of text.split('\n')){
    if(/^\S/.test(line)) entries.push({ head:line, body:'' });
    else{ const last=entries.at(-1); if(last&&/^\s+\S/.test(line)) last.body+=line.trim()+'\n'; }
  }
  return entries.filter(entry=>entry.body);
}

function entryFor(name:string, version?:string):{ head:string; body:string }{
  const found=noticeEntries(notice).filter(entry=>entry.head.startsWith(name)&&(!version||entry.head.includes(version)));
  assert.equal(found.length,1,'NOTICE has one entry for '+name+(version?' '+version:''));
  return must(found[0],'the entry for '+name);
}

test('every project on the About page has its own NOTICE entry with its source, licence and licence text', () => {
  for(const group of about.LICENCE_GROUPS) for(const item of group.items){
    const entry=entryFor(item.name,item.version);
    assert.match(entry.body,new RegExp('^Licence: '+item.licence.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:\\b|-)','m'),item.name+': its entry names its licence '+item.licence);
    assert.ok(entry.body.includes('Source: '+item.source),item.name+': its entry links its source '+item.source);
    assert.ok(entry.body.includes(item.text),item.name+': its entry names its licence text '+item.text);
  }
  const staged=mkdtempSync(path.join(tmpdir(),'builder-licences-'));
  after(()=>rmSync(staged,{ recursive:true, force:true }));
  packager.copyRuntimeTree(path.join(packager.packagerConfig.ROOT,'assets','licences'),staged,'assets/licences');
  assert.match(readFileSync(path.join(staged,'assets/licences/GPL-3.0.txt'),'utf8'),/^\s+GNU GENERAL PUBLIC LICENSE\n\s+Version 3, 29 June 2007\n/,'the GPL-3.0 text, verbatim');
});

test('the components embedded in the vendored bundles are in NOTICE and in the licence file a packaged Builder ships', () => {
  const embedded:Record<string,{ bundle:string; file:string; licence:string; components:string[] }>={
    jszip:{ bundle:'JSZip', file:'assets/vendor/jszip-3.10.1.min.js', licence:'assets/vendor/jszip-3.10.1.LICENSE.txt', components:['pako','lie','immediate','setimmediate'] },
    qrcode:{ bundle:'node-qrcode', file:'assets/vendor/qrcode-1.5.4.mjs', licence:'assets/vendor/qrcode-1.5.4.LICENSE.txt', components:['dijkstrajs'] },
  };
  const staged=mkdtempSync(path.join(tmpdir(),'builder-notice-'));
  try{
    packager.copyRuntimeTree(path.join(packager.packagerConfig.ROOT,'assets','vendor'),staged,'assets/vendor');
    for(const { bundle, file, licence, components } of Object.values(embedded)){
      const entry=entryFor(bundle);
      assert.ok(entry.body.includes(file),bundle+': its entry names the vendored file '+file);
      assert.ok(entry.body.includes(licence),bundle+': its entry names the licence file '+licence);
      const shippedPath=path.join(staged,licence);
      assert.ok(existsSync(shippedPath),licence+' is copied into a packaged Builder');
      const shipped=readFileSync(shippedPath,'utf8');
      const appended=shipped.slice(shipped.indexOf('embedded in '+path.basename(file)));
      assert.ok(appended.length<shipped.length&&appended.includes('Permission is hereby granted'),licence+' carries the MIT text for the components embedded in '+path.basename(file));
      for(const component of components){
        assert.match(entry.body,new RegExp('^'+component+' \\d','m'),bundle+': its entry lists the embedded '+component);
        assert.match(appended,new RegExp('^'+component+' \\d[^\\n]*\\n(?:  [^\\n]*\\n)*?  Copyright','m'),component+': its copyright line ships in '+licence);
      }
    }
    assert.match(readFileSync(path.join(staged,'assets/vendor/jszip-3.10.1.LICENSE.txt'),'utf8'),/Jean-loup Gailly and Mark Adler[\s\S]*This notice may not be removed/,'the zlib licence of the zlib port inside pako ships too');
  }finally{ rmSync(staged,{ recursive:true, force:true }); }
  assert.match(read('../assets/vendor/jszip-3.10.1.min.js'),/JSZip uses the library pako/,'the JSZip build still embeds pako');
  assert.match(read('../assets/vendor/qrcode-1.5.4.mjs'),/single_source_shortest_paths/,'the QR build still embeds dijkstrajs');
});

test('every runtime dependency and the pinned STEP kernel are in NOTICE', () => {
  const pkg=JSON.parse(read('../package.json')) as { dependencies?:Record<string,string> };
  for(const [name,version] of Object.entries(pkg.dependencies??{})){
    assert.ok(entryFor(name,version),'NOTICE names '+name+' at '+version);
  }
  entryFor(kernel.KERNEL_PACKAGE+' '+kernel.KERNEL_VERSION);
});
