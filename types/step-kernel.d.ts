// The STEP download's geometry kernel, imported from jsDelivr at run time
// (core/step-assembly/kernel.ts). Its emscripten factory, typed at the boundary.
declare module 'https://cdn.jsdelivr.net/npm/replicad-opencascadejs@1.1.0/dist/replicad_single.js' {
  const factory:(options:Record<string,unknown>)=>Promise<unknown>;
  export default factory;
}
