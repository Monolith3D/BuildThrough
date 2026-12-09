export const SLOT_ENGAGEMENT_MM=5;

export const M5_STOCK_LENGTHS_MM:readonly number[]=[8,10,12,16,20,25,30];

export function slotScrewNeedMm(stackMm:number,engagementMm:number=SLOT_ENGAGEMENT_MM):number{
  if(typeof stackMm!=='number'||!Number.isFinite(stackMm)||stackMm<0) throw new RangeError(`slot-fastener: a clamped stack is zero or more mm, got ${String(stackMm)}`);
  return stackMm+engagementMm;
}

export function slotScrewLengthMm(stackMm:number,stock:readonly number[]=M5_STOCK_LENGTHS_MM,engagementMm:number=SLOT_ENGAGEMENT_MM):number{
  const need=slotScrewNeedMm(stackMm,engagementMm);
  const length=[...stock].sort((a,b)=>a-b).find(candidate=>candidate>=need-1e-9);
  if(length===undefined) throw new RangeError(`slot-fastener: no stock length reaches ${need} mm (a ${stackMm} mm stack plus ${engagementMm} mm in the slot)`);
  return length;
}

export function slotEngagementMm(lengthMm:number,stackMm:number):number{
  return lengthMm-stackMm;
}

export function slotM5Bhcs(stackMm:number):`M5x${number} BHCS`{
  return `M5x${slotScrewLengthMm(stackMm)} BHCS`;
}

export function slotScrewProblems(screwLengthMm:number,stackMm:number,stock:readonly number[]=M5_STOCK_LENGTHS_MM):string[]{
  const problems:string[]=[];
  const engagement=slotEngagementMm(screwLengthMm,stackMm);
  if(engagement<SLOT_ENGAGEMENT_MM-1e-9) problems.push(`a ${screwLengthMm} mm screw through a ${stackMm} mm stack reaches ${engagement} mm into the slot, under the ${SLOT_ENGAGEMENT_MM} mm engagement`);
  if(!stock.includes(screwLengthMm)) problems.push(`${screwLengthMm} mm is not a stock length (${stock.join(', ')})`);
  else {
    const rule=slotScrewLengthMm(stackMm,stock);
    if(rule!==screwLengthMm) problems.push(`a ${stackMm} mm stack takes ${rule} mm by the slot rule, not ${screwLengthMm} mm`);
  }
  return problems;
}

export function screwLengthOf(name:string):number|null{
  const match=/^M\d+x(\d+(?:\.\d+)?)\b/.exec(String(name));
  return match?Number(match[1]):null;
}
