import { chainMemberIndexes } from '../../core/step-chain.js';
import { timelineStepMovingTargets } from '../../core/stage-timeline.js';
import type { TimelineSequence } from '../../core/stage-timeline.js';

type Json = Record<string, unknown>;

export const REFERENCE_SHOT_SIZE = { width: 1200, height: 900 } as const;

export const ROLE_TINT_PALETTE = {
  mover: '#00d4ff',
  receiver: '#f43f5e',
  context: '#4b5563',
  backdrop: '#141923',
} as const;

export const ROLE_TINT_LEGEND = {
  mover: 'cyan (#00d4ff)',
  receiver: 'red (#f43f5e)',
  context: 'gray (#4b5563)',
} as const;

export interface RoleTintSpec {
  movers?: readonly string[];
  receivers?: readonly string[];
  receiversByMover?: Readonly<Record<string, readonly string[]>>;
}

interface ReferenceFrameCaptureOptions {
  width: number;
  height: number;
  tint: boolean;
  roleTint?: RoleTintSpec | null;
}

interface RoleTintProject {
  connectionsOf: ReadonlyMap<string, readonly { members: readonly { occId: string }[] }[]>;
  occ: ReadonlyMap<string, { fastener?: unknown }>;
}

export function shotModeFields(tint: boolean): { frame: '4:3'; mode: 'diagnostic' | 'appearance'; legend?: typeof ROLE_TINT_LEGEND } {
  return tint ? { frame: '4:3', mode: 'diagnostic', legend: ROLE_TINT_LEGEND } : { frame: '4:3', mode: 'appearance' };
}

export function roleTintForStep(project: RoleTintProject, seq: { steps: Json[]; stageTimelines?: Record<string, unknown> }, stepKey: string, admittedKeys?: ReadonlySet<string>): RoleTintSpec {
  const head = seq.steps.findIndex(row => row['key'] === stepKey);
  if (head < 0) return { movers: [], receivers: [], receiversByMover: {} };
  const moverSet = new Set<string>();
  const indexes = chainMemberIndexes(seq.steps, head);
  for (const idx of indexes) {
    const key = String(seq.steps[idx]?.['key'] ?? '');
    if (admittedKeys && !admittedKeys.has(key)) continue;
    for (const target of timelineStepMovingTargets(seq as unknown as TimelineSequence, idx)) {
      moverSet.add(target);
      const base = target.split('#')[0];
      if (base) moverSet.add(base);
    }
  }
  const receiverSet = new Set<string>();
  const receiversByMover: Record<string, string[]> = {};
  for (const key of moverSet) {
    const base = key.split('#')[0] ?? key;
    const occId = base.replace(/^occ\|/, '');
    const partners = new Set<string>();
    for (const connection of project.connectionsOf.get(occId) ?? []) {
      for (const member of connection.members) {
        if (member.occId === occId || project.occ.get(member.occId)?.fastener) continue;
        const recvKey = `occ|${member.occId}`;
        if (!moverSet.has(recvKey)) {
          receiverSet.add(recvKey);
          partners.add(recvKey);
        }
      }
    }
    if (partners.size) {
      receiversByMover[key] = [...partners];
      receiversByMover[base] = [...partners];
    }
  }
  return { movers: [...moverSet], receivers: [...receiverSet], receiversByMover };
}

export function captureReferenceFrameJs(options: ReferenceFrameCaptureOptions): string {
  const payload = JSON.stringify({
    width: Math.max(1, Math.round(options.width)),
    height: Math.max(1, Math.round(options.height)),
    tint: options.tint,
    movers: [...(options.roleTint?.movers ?? [])],
    receivers: [...(options.roleTint?.receivers ?? [])],
    receiversByMover: options.roleTint?.receiversByMover ?? null,
    palette: ROLE_TINT_PALETTE,
  });
  return `(async()=>{
  const cfg=${payload};
  const THREE=await import('three');
  const {ST}=await import('./core/state.js');
  const {MODEL_STATE}=await import('./core/state-model.js');
  const {CURSOR_STATE}=await import('./core/state-cursor.js');
  const {SEQUENCE_STATE}=await import('./core/state-sequence.js');
  const {applyReferenceFov}=await import('./core/reference-frame.js');
  const {matchOrthographic}=await import('./core/viewport-safe.js');
  const {createThumbCaptureTarget}=await import('./core/thumb-target.js');
  const {paintRenderOverThumbnailBackdrop}=await import('./core/thumb-backdrop.js');
  const {syncFrameLayer}=await import('./core/frame-scene.js');
  const {applyLight}=await import('./core/appearance.js');
  const {stepMotionInvolved}=await import('./core/sequence.js');
  const {invalidate}=await import('./core/instance.js');
  const nav=await import('./builder/app-stage-nav.js');
  const hl=await import('./builder/app-highlight.js');
  const W=cfg.width, H=cfg.height, aspect=W/H;
  const camP=ST.cameraP;
  const camO=ST.camera instanceof THREE.OrthographicCamera?ST.camera:null;
  const fitAspect0=ST.fitAspect;
  const aspect0=camP.aspect, fov0=camP.fov;
  const viewP0=camP.view?Object.assign({},camP.view):null;
  const ortho0=camO?{left:camO.left,right:camO.right,top:camO.top,bottom:camO.bottom,near:camO.near,far:camO.far,zoom:camO.zoom,pos:camO.position.clone(),view:camO.view?Object.assign({},camO.view):null}:null;
  const oldTarget=ST.renderer.getRenderTarget();
  const oldClear=new THREE.Color();
  ST.renderer.getClearColor(oldClear);
  const oldAlpha=ST.renderer.getClearAlpha();
  const oldBg=ST.scene.background;
  const savedMaterials=new Map();
  const tempMaterials=[];
  const target=createThumbCaptureTarget(ST.renderer,W,H,{samples:0});
  try{
    ST.fitAspect=aspect;
    camP.clearViewOffset();
    camP.aspect=aspect;
    applyReferenceFov(camP,aspect);
    camP.updateProjectionMatrix();
    if(camO) matchOrthographic(camO,camP);
    if(cfg.tint){
      const browserMovers=new Set();
      const steps=SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.steps||[];
      const vi=CURSOR_STATE.previewVariant;
      for(let idx=nav.displayedStep(CURSOR_STATE.cur);idx!=null;idx=nav.chainNext(idx)){
        const step=steps[idx];
        if(!step) continue;
        for(const k of stepMotionInvolved(step,vi)){ browserMovers.add(k); const b=String(k).split('#')[0]; if(b) browserMovers.add(b); }
      }
      const moverSet=new Set(browserMovers);
      if(!moverSet.size){
        for(const k of cfg.movers){ moverSet.add(k); const b=String(k).split('#')[0]; if(b) moverSet.add(b); }
      }
      const receiverSet=new Set();
      const receiverSource=cfg.receiversByMover&&browserMovers.size
        ?[...moverSet].flatMap(k=>cfg.receiversByMover[k]||[])
        :cfg.receivers;
      for(const k of receiverSource){
        const b=String(k).split('#')[0];
        if(moverSet.has(k)||(b&&moverSet.has(b))) continue;
        receiverSet.add(k);
        if(b) receiverSet.add(b);
      }
      const specs={
        mover:{color:cfg.palette.mover,emissive:'#006880',emissiveIntensity:0.12,roughness:0.48,metalness:0.05},
        receiver:{color:cfg.palette.receiver,emissive:'#7f1d2d',emissiveIntensity:0.12,roughness:0.48,metalness:0.05},
        context:{color:cfg.palette.context,emissive:'#000000',emissiveIntensity:0,roughness:0.68,metalness:0.04},
      };
      const cache=new Map();
      const roleMat=(role,orig)=>{
        if(orig&&(orig.visible===false||orig.colorWrite===false)) return orig;
        const transparent=!!(orig&&orig.transparent&&typeof orig.opacity==='number'&&orig.opacity<0.99);
        const opacity=transparent?orig.opacity:1;
        const depthWrite=transparent&&orig&&typeof orig.depthWrite==='boolean'?orig.depthWrite:true;
        const side=orig&&typeof orig.side==='number'?orig.side:THREE.FrontSide;
        const key=role+'|'+side+'|'+(transparent?opacity.toFixed(3):'1')+'|'+(depthWrite?1:0);
        let mat=cache.get(key);
        if(!mat){
          const s=specs[role];
          mat=new THREE.MeshStandardMaterial({color:s.color,emissive:s.emissive,emissiveIntensity:s.emissiveIntensity,roughness:s.roughness,metalness:s.metalness,transparent,opacity,depthWrite,side});
          cache.set(key,mat);
          tempMaterials.push(mat);
        }
        return mat;
      };
      const swapMesh=(mesh,role)=>{
        if(!mesh||!mesh.isMesh||savedMaterials.has(mesh)) return;
        if(mesh.userData&&mesh.userData.beltEnd) return;
        const orig=mesh.material;
        const hidden=Array.isArray(orig)?orig.every(m=>m&&(m.visible===false||m.colorWrite===false)):!!(orig&&(orig.visible===false||orig.colorWrite===false));
        if(hidden) return;
        savedMaterials.set(mesh,orig);
        mesh.material=Array.isArray(orig)?orig.map(m=>roleMat(role,m)):roleMat(role,orig);
      };
      for(const [k,entry] of MODEL_STATE.registry.entries()){
        const keys=[k];
        const b=String(k).split('#')[0];
        if(b&&b!==k) keys.push(b);
        for(const src of entry.narrationSourceKeys||[]){ keys.push(src); const sb=String(src).split('#')[0]; if(sb) keys.push(sb); }
        const role=keys.some(x=>moverSet.has(x))?'mover':keys.some(x=>receiverSet.has(x))?'receiver':'context';
        for(const mesh of entry.meshes||[]) swapMesh(mesh,role);
        const instances=entry.smartObject&&entry.smartObject.instances;
        if(instances&&typeof instances.values==='function'){
          for(const inst of instances.values()){
            for(const mesh of inst&&inst.meshes||[]) swapMesh(mesh,role);
          }
        }
      }
    } else {
      hl.clearMoveHighlight();
    }
    ST.scene.background=null;
    ST.renderer.setClearColor(0x000000,0);
    syncFrameLayer(ST.camera);
    applyLight();
    const buf=target.capture(ST.scene,ST.camera);
    const cv=document.createElement('canvas'); cv.width=W; cv.height=H;
    const fg=document.createElement('canvas'); fg.width=W; fg.height=H;
    const ctx=cv.getContext('2d'), fgCtx=fg.getContext('2d');
    if(!ctx||!fgCtx) throw new Error('reference frame 2d context unavailable');
    if(cfg.tint){
      const img=fgCtx.createImageData(W,H);
      for(let y=0;y<H;y++) img.data.set(buf.subarray((H-1-y)*W*4,(H-y)*W*4),y*W*4);
      fgCtx.putImageData(img,0,0);
      ctx.fillStyle=cfg.palette.backdrop;
      ctx.fillRect(0,0,W,H);
      ctx.drawImage(fg,0,0);
    } else {
      paintRenderOverThumbnailBackdrop(ctx,fgCtx,buf,W,H);
    }
    return cv.toDataURL('image/png').replace(/^data:image\\/png;base64,/,'');
  } finally {
    for(const [mesh,orig] of savedMaterials.entries()) mesh.material=orig;
    for(const mat of tempMaterials) mat.dispose();
    target.dispose();
    ST.fitAspect=fitAspect0;
    camP.aspect=aspect0;
    camP.fov=fov0;
    if(viewP0&&viewP0.enabled) camP.setViewOffset(viewP0.fullWidth,viewP0.fullHeight,viewP0.offsetX,viewP0.offsetY,viewP0.width,viewP0.height);
    else camP.clearViewOffset();
    camP.updateProjectionMatrix();
    if(camO&&ortho0){
      camO.left=ortho0.left; camO.right=ortho0.right; camO.top=ortho0.top; camO.bottom=ortho0.bottom;
      camO.near=ortho0.near; camO.far=ortho0.far; camO.zoom=ortho0.zoom;
      camO.position.copy(ortho0.pos);
      if(ortho0.view&&ortho0.view.enabled) camO.setViewOffset(ortho0.view.fullWidth,ortho0.view.fullHeight,ortho0.view.offsetX,ortho0.view.offsetY,ortho0.view.width,ortho0.view.height);
      else camO.clearViewOffset();
      camO.updateProjectionMatrix();
    }
    ST.scene.background=oldBg;
    ST.renderer.setRenderTarget(oldTarget);
    ST.renderer.setClearColor(oldClear,oldAlpha);
    if(!cfg.tint) hl.updateMoveHighlight();
    syncFrameLayer(ST.camera);
    applyLight();
    invalidate();
  }
})()`;
}
