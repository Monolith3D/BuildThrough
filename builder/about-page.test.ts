// The Builder credits the open-source code it runs on in ONE place: the About page, opened from the
// top-right button of the project root's header and nowhere else. The page is the Download page's
// layout with other cards in it, and it also names the Builder's version and the sequence revision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { at, must } from '../core/checked.js';
import { threePackageFile } from '../pipeline/three_package.ts';

const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');
const shell=read('./shell.ts');
const about=await import('./about-surface.js');

// ── the page: Download's cards, the BOM's groups ──
test("the page: Download's cards, the BOM's groups", () => {
  const at=shell.indexOf('id="aboutPanel"');
  assert.ok(at>0,'the About panel is in the shell');
  const panel=shell.slice(at,shell.indexOf('</div>\n  </div>\n</div>',at));
  assert.match(panel,/id="aboutBody" class="builder-page-body"/);
  assert.match(panel,/<section class="delivsec" id="licSec">/);
  assert.match(panel,/<div class="delivcol delivcol-side">\s*<section class="delivsec" id="verSec">/);

  const groups=about.licenceGroupsHTML();
  assert.equal((groups.match(/<details class="bomcat">/g)||[]).length,about.LICENCE_GROUPS.length,'one BOM category per licence group');
  const entry=(name:string)=>{
    for(const g of about.LICENCE_GROUPS) for(const it of g.items) if(it.name.startsWith(name)) return it;
    assert.fail('the page names '+name);
  };
  assert.equal(entry('replicad-opencascadejs').licence,'LGPL-2.1');
  assert.equal(entry('replicad-opencascadejs').source,'https://github.com/sgenoud/replicad/tree/main/packages/replicad-opencascadejs');
  assert.equal(entry('Open CASCADE Technology').source,'https://github.com/Open-Cascade-SAS/OCCT');
  assert.equal(entry('three.js').text,'vendor/three/LICENSE.txt');
  assert.equal(entry('JSZip').text,'assets/vendor/jszip-3.10.1.LICENSE.txt');
  assert.equal(entry('node-qrcode').text,'assets/vendor/qrcode-1.5.4.LICENSE.txt');
  for(const g of about.LICENCE_GROUPS) for(const it of g.items){
    assert.ok(existsSync(threePackageFile(it.text)??new URL('../'+it.text,import.meta.url)),it.text+' exists and ships with the Builder');
    assert.match(about.licenceRowHTML(it),new RegExp('<td class="qty">'+it.licence.replace('.','\\.')+'</td>'),'the licence stands where a BOM row keeps its quantity');
  }
  assert.match(read('../assets/licences/LGPL-2.1.txt'),/^\s+GNU LESSER GENERAL PUBLIC LICENSE\n\s+Version 2\.1, February 1999/,'the LGPL-2.1 text, verbatim');
});

// ── the version card ──
test('the version card', async () => {
  const rows=about.versionRowsHTML({projectLabel:'Example Assembly', sequenceRevision:2666, builderVersion:{version:'2026.09.26', commit:'46d9db6'}});
  assert.match(rows,/<div class="pkgrow">Builder<span>2026\.09\.26 · 46d9db6<\/span><\/div>/);
  assert.match(rows,/<div class="pkgrow">Example Assembly assembly sequence<span>Revision 2666<\/span><\/div>/);
  // A compiled guide says the join graph revision it was written from: the number that orders guides.
  const compiled=about.versionRowsHTML({projectLabel:'Alpha Assembly', sequenceRevision:97, graphRevision:260, builderVersion:null});
  assert.match(compiled,/<div class="pkgrow">Alpha Assembly assembly sequence<span>Graph revision 260<\/span><\/div>/);
  assert.match(about.builderVersionText({version:'2026.09.26', commit:'46d9db6', local:true}),/\(local\)$/,'a dev machine never passes for a release');
  const stamped=await about.fetchBuilderVersion((async()=>({ok:true, json:async()=>({version:'2026.09.26', commit:'46d9db6'})})) as unknown as typeof fetch);
  assert.deepEqual(stamped,{version:'2026.09.26', commit:'46d9db6', local:false});
  assert.equal(await about.fetchBuilderVersion((async()=>({ok:false, status:404})) as unknown as typeof fetch),null,'no stamp file: an unstamped local build');
  // a read that failed says nothing about which build this is, so it never claims a local one
  assert.equal(await about.fetchBuilderVersion((async()=>({ok:false, status:503})) as unknown as typeof fetch),about.VERSION_UNAVAILABLE);
  assert.equal(await about.fetchBuilderVersion((async()=>{ throw new Error('offline'); })),about.VERSION_UNAVAILABLE);
  assert.equal(about.builderVersionText(about.VERSION_UNAVAILABLE),'Unavailable');
  assert.equal(about.builderVersionText(null),'Local build, unstamped');
});

test('referenced geometry retains its own source and licence beside project geometry',()=>{
  const credit={name:'Donor Frame',licence:'GPL-3.0',source:'https://github.com/example-org/donor-frame',text:'https://github.com/example-org/donor-frame/blob/main/LICENSE',what:'Reference geometry used to explain assembly.'};
  const groups=about.aboutGroups({label:'Example Assembly',repo:'example-org/example-assembly',repoLicense:'CC BY-NC-SA 4.0'},[credit]);
  assert.equal(must(groups.at(-1),'source credit group').name,'Narration geometry');
  assert.equal(about.licenceCount(groups),about.licenceCount(about.aboutGroups({label:'Example Assembly'}))+1);
  const row=about.licenceRowHTML(at(must(groups.at(-1),'source credit group').items,0));
  assert.match(row,/GPL-3.0/);assert.match(row,/example-org\/donor-frame/);assert.match(row,/main\/LICENSE/);
});
