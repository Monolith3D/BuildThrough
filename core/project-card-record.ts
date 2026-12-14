export const PROJECT_THUMBNAIL_NAME='thumbnail.jpg';

export interface ProjectCardRecord {
  dataset:string;
  config:string;
  inputs:string;
  image:string;
  capturedAt:string;
}
const HASH=/^[0-9a-f]{64}$/;

export function cardRecordProves(record:unknown, inputs:string|null, image:string):boolean{
  if(!record||typeof record!=='object') return false;
  const doc=record as Partial<ProjectCardRecord>;
  return HASH.test(doc.inputs??'')&&(inputs===null||doc.inputs===inputs)&&HASH.test(image)&&doc.image===image;
}
