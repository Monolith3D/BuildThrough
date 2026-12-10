import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upgradePrinterCode } from './printer-config.js';
import { dimensionTail } from './dimensions.js';
import { configCode, parseConfigCode, resolveBuildConfig } from './build-lanes.js';
import { must } from './checked.js';
import type { MatrixDocument } from './matrix-document.js';
import { frameTree, withHost } from './frame-tree.support.ts';

const full = withHost(frameTree());

test('saved printer addresses with door=N open with Doors off once None leaves the Doors tab', () => {
  const pinned: MatrixDocument = {
    ...full,
    axes: [
      ...full.axes.map(axis => axis.id === 'door' ? { ...axis, values: axis.values.filter(v => v.code !== 'N') } : axis),
      { id: 'with_doors', label: 'Doors', values: [{ code: 'Y', default: true }, { code: 'N' }] },
    ],
    codeOrder: [...(full.codeOrder ?? []), 'with_doors'],
  };
  const legacyUpgraded = upgradePrinterCode(pinned, 'FL-44-M-N-15-M-5-2-T-F-350-300-400-0');
  const legacyParsed = must(parseConfigCode(pinned, legacyUpgraded), 'legacy door=N code');
  assert.equal(legacyParsed.door, 'E');
  assert.equal(legacyParsed.with_doors, 'N');
  assert.deepEqual(dimensionTail(pinned, legacyUpgraded), ['350', '300', '400', '0']);

  const defaults = Object.fromEntries(pinned.axes.map(a => [a.id, must(a.values.find(v => v.default) || a.values[0], a.id).code]));
  const baseCode = configCode(pinned, defaults).split('-');
  const doorAt = (pinned.codeOrder ?? []).indexOf('door');
  baseCode[doorAt] = 'N';
  const savedWithDoorNone = [...baseCode, '300', '300', '300'].join('-');
  const migrated = upgradePrinterCode(pinned, savedWithDoorNone);
  const parsed = must(parseConfigCode(pinned, migrated), 'full door=N code');
  assert.equal(parsed.door, 'E');
  assert.equal(parsed.with_doors, 'N');
  assert.deepEqual(dimensionTail(pinned, migrated), ['300', '300', '300']);
});

// A mod part joined the printer builds after their addresses were shared (pipeline/build_printer_projects.ts applyMods
// appends an addon include field after the extrusion finish). An address saved before has one letter less, or
// two when it also predates the finish, so its size tail must not be read early: it opens without the new part, black,
// at its own sizes and top hat.
test('a printer build address saved before a mod part joined keeps its sizes, and the new part starts Not included', () => {
  const include=(id:string,tab:string)=>({id,label:id,tab,values:[{code:'N',label:'Not included',default:true},{code:'Y',label:'Included'}]});
  const parts=['with_gantry','with_frame','with_panels','with_doors'];
  const older={...full,axes:[...full.axes,...parts.map(id=>include(id,'gantry'))],codeOrder:[...(full.codeOrder||[]).filter(id=>id!=='finish'),...parts,'finish'],
    rows:[...full.rows,...parts.flatMap(id=>['N','Y'].map(code=>({id:`opt_${id}_${code}`.toLowerCase(),name:`option:${id}.${code}`,section:'OPT',kind:'option' as const,optAxis:id,optCode:code,cells:{}})))]} as MatrixDocument;
  const current={...older,axes:[...older.axes,include('with_addon','addon')],codeOrder:[...(older.codeOrder||[]),'with_addon'],
    rows:[...older.rows,...['N','Y'].map(code=>({id:`opt_with_addon_${code}`.toLowerCase(),name:`option:with_addon.${code}`,section:'OPT',kind:'option' as const,optAxis:'with_addon',optCode:code,cells:{}}))]} as MatrixDocument;
  const defaults=Object.fromEntries(older.axes.map(a=>[a.id,must(a.values.find(v=>v.default)||a.values[0],'the default of '+a.id).code]));
  for(const family of ['FI','FL']){
    const cfg=resolveBuildConfig(older,{...defaults,family,with_gantry:'Y',with_frame:'Y'});
    const letters=configCode(older,{...cfg,finish:'N'});
    assert.equal(letters.split('-').at(-1),'N','the finish is the last letter before the addon joined');
    const beforeFinish=letters.split('-').slice(0,-1).join('-');
    const tail=family==='FI'?['300','400','350','50']:['300','400','350'];
    for(const [saved,finish] of [[letters,'N'],[beforeFinish,'B']] as const) for(const code of [[saved,...tail].join('-'),saved]){
      const upgraded=upgradePrinterCode(current,code);
      const parsed=must(parseConfigCode(current,upgraded),'the saved address '+code);
      assert.equal(parsed.with_addon,'N','the new part starts Not included');
      assert.equal(parsed.finish,finish,`${code}: the finish it spells, or black`);
      for(const axis of older.axes) if(axis.id!=='finish') assert.equal(parsed[axis.id],cfg[axis.id],`${code}: ${axis.id} kept`);
      assert.deepEqual(dimensionTail(current,upgraded),code===saved?[]:tail,'the size tail is read where it was written');
    }
    for(const addon of ['Y','N']){
      const now=[configCode(current,{...cfg,with_addon:addon}),...tail].join('-');
      assert.equal(upgradePrinterCode(current,now),now);
      assert.equal(must(parseConfigCode(current,now),'the current address').with_addon,addon);
      assert.deepEqual(dimensionTail(current,now),tail);
    }
    const wrong=[letters,'Q',...tail].join('-');
    assert.equal(upgradePrinterCode(current,wrong),wrong);
  }
  const legacy=upgradePrinterCode(current,'FL-44-M-E-15-M-5-2-T-F-350-300-400-0');
  assert.equal(must(parseConfigCode(current,legacy),'the upgraded Frame-only code').vertical,'44');
  assert.deepEqual(dimensionTail(current,legacy),['350','300','400','0']);
});
