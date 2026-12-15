import { chainMemberIndexes } from '../../core/step-chain.js';
import { timelineStepMovingTargets, type TimelineSequence } from '../../core/stage-timeline.js';

type Json = Record<string, unknown>;
export const REFERENCE_SHOT_SIZE = { width: 1200, height: 900 } as const;
export const ROLE_TINT_PALETTE = { mover: '#00d4ff', receiver: '#f43f5e', context: '#4b5563', backdrop: '#141923' } as const;
export const ROLE_TINT_LEGEND = { mover: 'cyan (#00d4ff)', receiver: 'red (#f43f5e)', context: 'gray (#4b5563)' } as const;
export interface RoleTintSpec {
  movers?: readonly string[];
  receivers?: readonly string[];
  receiversByMover?: Readonly<Record<string, readonly string[]>>
}
interface RoleTintProject {
  connectionsOf: ReadonlyMap<string, readonly { members: readonly { occId: string }[] }[]>;
  occ: ReadonlyMap<string, { fastener?: unknown }>
}

export const shotModeFields = (tint: boolean): { frame: '4:3'; mode: 'diagnostic' | 'appearance'; legend?: typeof ROLE_TINT_LEGEND } =>
  tint ? { frame: '4:3', mode: 'diagnostic', legend: ROLE_TINT_LEGEND } : { frame: '4:3', mode: 'appearance' };

const addKey = (set: Set<string>, key: string): void => {
  set.add(key);
  const base = key.split('#')[0];
  if (base) set.add(base);
};

export function roleTintForStep(project: RoleTintProject, seq: { steps: Json[]; stageTimelines?: Record<string, unknown> }, stepKey: string, admittedKeys?: ReadonlySet<string>): RoleTintSpec {
  const head = seq.steps.findIndex(row => row['key'] === stepKey);
  if (head < 0) return { movers: [], receivers: [], receiversByMover: {} };
  const moverSet = new Set<string>();
  const receiverSet = new Set<string>();
  const receiversByMover: Record<string, string[]> = {};
  for (const idx of chainMemberIndexes(seq.steps, head)) {
    const key = String(seq.steps[idx]?.['key'] ?? '');
    if (!admittedKeys || admittedKeys.has(key)) for (const target of timelineStepMovingTargets(seq as unknown as TimelineSequence, idx)) addKey(moverSet, target);
  }
  for (const key of moverSet) {
    const base = key.split('#')[0] ?? key;
    const occId = base.replace(/^occ\|/, '');
    const partners = new Set<string>();
    for (const connection of project.connectionsOf.get(occId) ?? []) for (const member of connection.members) {
      if (member.occId === occId || project.occ.get(member.occId)?.fastener) continue;
      const recvKey = `occ|${member.occId}`;
      if (!moverSet.has(recvKey)) {
        receiverSet.add(recvKey);
        partners.add(recvKey);
      }
    }
    if (partners.size) receiversByMover[key] = receiversByMover[base] = [...partners];
  }
  return { movers: [...moverSet], receivers: [...receiverSet], receiversByMover };
}

export function captureReferenceFrameJs(options: { width: number; height: number; tint: boolean; roleTint?: RoleTintSpec | null }): string {
  const payload = JSON.stringify({
    width: Math.max(1, Math.round(options.width)), height: Math.max(1, Math.round(options.height)), tint: options.tint,
    movers: [...(options.roleTint?.movers ?? [])], receivers: [...(options.roleTint?.receivers ?? [])],
    receiversByMover: options.roleTint?.receiversByMover ?? null, palette: ROLE_TINT_PALETTE,
  });
  return `(async()=>{
  const cfg=${payload}, imp=async s=>await import(s);
  const [THREE,{ST},{MODEL_STATE},{CURSOR_STATE},{SEQUENCE_STATE},{applyReferenceFov},{matchOrthographic},{createThumbCaptureTarget},{paintRenderOverThumbnailBackdrop},{syncCameraLayers},{applyLight},{stepMotionInvolved},{invalidate},nav,hl]=await Promise.all([
    'three','./core/state.js','./core/state-model.js','./core/state-cursor.js','./core/state-sequence.js','./core/reference-frame.js','./core/viewport-safe.js',
    './core/thumb-target.js','./core/thumb-backdrop.js','./core/project-plugins.js','./core/appearance.js','./core/sequence.js','./core/instance.js','./builder/app-stage-nav.js','./builder/app-highlight.js',
  ].map(imp));
  const W=cfg.width, H=cfg.height, aspect=W/H, camP=ST.cameraP, camO=ST.camera instanceof THREE.OrthographicCamera?ST.camera:null;
  const fitAspect0=ST.fitAspect, aspect0=camP.aspect, fov0=camP.fov, viewP0=camP.view?{...camP.view}:null;
  const ortho0=camO?{s:{left:camO.left,right:camO.right,top:camO.top,bottom:camO.bottom,near:camO.near,far:camO.far,zoom:camO.zoom},pos:camO.position.clone(),view:camO.view?{...camO.view}:null}:null;
  const oldTarget=ST.renderer.getRenderTarget(), oldClear=new THREE.Color(); ST.renderer.getClearColor(oldClear);
  const oldAlpha=ST.renderer.getClearAlpha(), oldBg=ST.scene.background, savedMaterials=new Map(), tempMaterials=[], target=createThumbCaptureTarget(ST.renderer,W,H,{samples:0});
  const restoreView=(c,v)=>{ if(v&&v.enabled) c.setViewOffset(v.fullWidth,v.fullHeight,v.offsetX,v.offsetY,v.width,v.height); else c.clearViewOffset(); };
  const addKey=(s,k)=>{ s.add(k); const b=String(k).split('#')[0]; if(b) s.add(b); };
  const isHidden=m=>!!(m&&(m.visible===false||m.colorWrite===false));
  try{
    ST.fitAspect=aspect; camP.clearViewOffset(); camP.aspect=aspect; applyReferenceFov(camP,aspect); camP.updateProjectionMatrix();
    if(camO) matchOrthographic(camO,camP);
    if(cfg.tint){
      const browserMovers=new Set(), steps=SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.steps||[], vi=CURSOR_STATE.previewVariant;
      for(let idx=nav.displayedStep(CURSOR_STATE.cur);idx!=null;idx=nav.chainNext(idx)){ const step=steps[idx]; if(step) for(const k of stepMotionInvolved(step,vi)) addKey(browserMovers,k); }
      const moverSet=new Set(browserMovers);
      if(!moverSet.size) for(const k of cfg.movers) addKey(moverSet,k);
      const receiverSet=new Set(), receiverSource=cfg.receiversByMover&&browserMovers.size?[...moverSet].flatMap(k=>cfg.receiversByMover[k]||[]):cfg.receivers;
      for(const k of receiverSource){ const b=String(k).split('#')[0]; if(!moverSet.has(k)&&!(b&&moverSet.has(b))) addKey(receiverSet,k); }
      const specs={ mover:{color:cfg.palette.mover,emissive:'#006880',emissiveIntensity:0.12,roughness:0.48,metalness:0.05}, receiver:{color:cfg.palette.receiver,emissive:'#7f1d2d',emissiveIntensity:0.12,roughness:0.48,metalness:0.05}, context:{color:cfg.palette.context,emissive:'#000000',emissiveIntensity:0,roughness:0.68,metalness:0.04} };
      const cache=new Map();
      const roleMat=(role,orig)=>{
        if(isHidden(orig)) return orig;
        const transparent=!!(orig&&orig.transparent&&typeof orig.opacity==='number'&&orig.opacity<0.99), opacity=transparent?orig.opacity:1;
        const depthWrite=transparent&&orig&&typeof orig.depthWrite==='boolean'?orig.depthWrite:true, side=orig&&typeof orig.side==='number'?orig.side:THREE.FrontSide;
        const key=role+'|'+side+'|'+(transparent?opacity.toFixed(3):'1')+'|'+(depthWrite?1:0);
        let mat=cache.get(key);
        if(!mat){ mat=new THREE.MeshStandardMaterial({...specs[role],transparent,opacity,depthWrite,side}); cache.set(key,mat); tempMaterials.push(mat); }
        return mat;
      };
      const swapMesh=(mesh,role)=>{
        if(!mesh||!mesh.isMesh||savedMaterials.has(mesh)||(mesh.userData&&mesh.userData.beltEnd)) return;
        const orig=mesh.material;
        if(Array.isArray(orig)?orig.every(isHidden):isHidden(orig)) return;
        savedMaterials.set(mesh,orig);
        mesh.material=Array.isArray(orig)?orig.map(m=>roleMat(role,m)):roleMat(role,orig);
      };
      for(const [k,entry] of MODEL_STATE.registry.entries()){
        const keys=new Set(); addKey(keys,k);
        for(const src of entry.narrationSourceKeys||[]) addKey(keys,src);
        const list=[...keys], role=list.some(x=>moverSet.has(x))?'mover':list.some(x=>receiverSet.has(x))?'receiver':'context';
        for(const mesh of entry.meshes||[]) swapMesh(mesh,role);
        const instances=entry.smartObject&&entry.smartObject.instances;
        if(instances&&typeof instances.values==='function') for(const inst of instances.values()) for(const mesh of inst&&inst.meshes||[]) swapMesh(mesh,role);
      }
    } else hl.clearMoveHighlight();
    ST.scene.background=null; ST.renderer.setClearColor(0x000000,0); syncCameraLayers(ST.camera); applyLight();
    const buf=target.capture(ST.scene,ST.camera), cv=document.createElement('canvas'), fg=document.createElement('canvas');
    cv.width=fg.width=W; cv.height=fg.height=H;
    const ctx=cv.getContext('2d'), fgCtx=fg.getContext('2d');
    if(!ctx||!fgCtx) throw new Error('reference frame 2d context unavailable');
    if(cfg.tint){
      const img=fgCtx.createImageData(W,H);
      for(let y=0;y<H;y++) img.data.set(buf.subarray((H-1-y)*W*4,(H-y)*W*4),y*W*4);
      fgCtx.putImageData(img,0,0); ctx.fillStyle=cfg.palette.backdrop; ctx.fillRect(0,0,W,H); ctx.drawImage(fg,0,0);
    } else paintRenderOverThumbnailBackdrop(ctx,fgCtx,buf,W,H);
    return cv.toDataURL('image/png').replace(/^data:image\\/png;base64,/,'');
  } finally {
    for(const [mesh,orig] of savedMaterials.entries()) mesh.material=orig;
    for(const mat of tempMaterials) mat.dispose();
    target.dispose(); ST.fitAspect=fitAspect0; camP.aspect=aspect0; camP.fov=fov0; restoreView(camP,viewP0); camP.updateProjectionMatrix();
    if(camO&&ortho0){ Object.assign(camO,ortho0.s); camO.position.copy(ortho0.pos); restoreView(camO,ortho0.view); camO.updateProjectionMatrix(); }
    ST.scene.background=oldBg; ST.renderer.setRenderTarget(oldTarget); ST.renderer.setClearColor(oldClear,oldAlpha);
    if(!cfg.tint) hl.updateMoveHighlight();
    syncCameraLayers(ST.camera); applyLight(); invalidate();
  }
})()`;
}
