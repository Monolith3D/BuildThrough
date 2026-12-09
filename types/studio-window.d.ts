// What the Builder keeps on `window`, declared once for every project that reads it.
//
// The authoring API bridge publishes MonolithBuilderAuthoring and the orientation
// tools call it, so the declaration cannot live in either module: a program that
// compiles one without the other would not see it. The timer and debug fields
// are the app shell's own.
import type * as THREE from 'three';

declare global {
  interface Window {
    BUILDER_GIT_HASH?:string;
    _orok?:ReturnType<typeof setTimeout>;
    _orrev?:ReturnType<typeof setTimeout>;
    _orso?:ReturnType<typeof setTimeout>;
    _ts?:ReturnType<typeof setTimeout>;
    __stop?:boolean;
    _fatMat?:THREE.ShaderMaterial;
    MonolithBuilderAuthoring?:Readonly<{
      version:number;
      editStageTimeline:(request:unknown)=>Promise<unknown>;
      auditInterference:(request:unknown)=>Promise<unknown>;
      /** Run a request from outside the editor, announced to the onExternalEdit listeners. */
      dispatchExternal:(requestId:string,request:unknown)=>Promise<unknown>;
      /** Listen to edits from outside the editor: begin before one runs, end after it ends. Returns the unsubscribe. */
      onExternalEdit:(begin:(requestId:string,request:unknown)=>void,end:(requestId:string)=>void)=>()=>void;
      authoringState:()=>unknown;
      dataset:()=>string;
      sequence:()=>unknown;
    }>;
    BUILDER?:Record<string,unknown>;
    __pf?:Uint8Array;
  }
}

export {};
