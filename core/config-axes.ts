export function engineStateToFullAxes<T extends object>(state:T = {} as T){
  const axes={...state};
  return {axes, cfg:{...axes}, cfgSize:null};
}

export function engineParityPass<T extends object>(state:T = {} as T){
  return engineStateToFullAxes(state);
}
