export type HighlightRGB=[number,number,number];
interface HighlightPaint { color:HighlightRGB; emissive:HighlightRGB }

export function highlightLightness(saturation:number):number{ return saturation>1e-3 ? 0.28 : 0.72; }
export function highlightBlend(base:HighlightRGB, tint:HighlightRGB, k:number):HighlightPaint{
  const t=k<=0?0:(k>=1?1:k);
  if(t<=0) return {color:[base[0],base[1],base[2]],emissive:[0,0,0]};
  return {
    color:[base[0]+(tint[0]-base[0])*t, base[1]+(tint[1]-base[1])*t, base[2]+(tint[2]-base[2])*t],
    emissive:[tint[0]*t, tint[1]*t, tint[2]*t]
  };
}
