export const SCHEMA_VERSION=3;
export const DATASET_ID_RE=/^[a-z0-9][a-z0-9-]*$/;
export const RECIPE_VERSION_RE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const REQUIRED_PATH_FIELDS=['manifest','base','lib','appearances','derivedDir'] as const;
export const OPTIONAL_PATH_FIELDS=['matrix','form'] as const;
export const DERIVED_FILES={bom:'bom.json',provenance:'provenance.json'} as const;
export type DerivedKey=keyof typeof DERIVED_FILES;
export const PROJECT_BASE_FILES={matrix:'decision_matrix.json',materialBindings:'material_bindings.json',faceGroups:'face_groups.json',smartObjects:'smart_objects.json'} as const;
export const GENERATORS=['frame'] as const;
export const PRINTER_ROLES=['frame','gantry','mod'] as const;
export const ROW_FIELDS:ReadonlySet<string>=new Set([
  'project','projectLabel','label','seq','instanced','derived',...REQUIRED_PATH_FIELDS,...OPTIONAL_PATH_FIELDS,
  'repo','repoLicense','description','generated','libParts','modelChunks','sceneLibraries','partNames','compose','printer',
  'stepAdapter','kitRepository','recipeVersion',
  'geometry',
]);

const REPO_RE=/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
export const DESCRIPTION_MAX=200;
const SCENE_LIBRARY_RE=/^variants\/library\/[a-z0-9-]+\/shared\.[a-f0-9]{64}\.glb$/;

const CAPABILITY_RE=/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+@[1-9][0-9]*$/;
const COMPOSE_FIELDS=new Set(['provides','mounts']);
const PRINTER_FIELDS=new Set(['id','label','role','source']);

type Row=Record<string,unknown>;
const record=(value:unknown):Row|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Row:null;

export const PROJECTS_FOLDER='projects/';
export function projectBase(documentsDir:string,project:string):string{
  return `${documentsDir}${PROJECTS_FOLDER}${project}/`;
}

export function unknownRowFields(row:Row):string[]{
  return Object.keys(row).filter(key=>!ROW_FIELDS.has(key));
}

export function checkDatasetRow(id:string,row:Row,documentsDir:string):void{
  const unknown=unknownRowFields(row);
  if(unknown.length) throw new Error(`${id}: unknown fields: ${unknown.join(', ')}`);
  if(row.partNames!==undefined&&typeof row.partNames!=='boolean') throw new Error(`${id}: partNames must be boolean`);
  if(row.instanced!==true) throw new Error(`${id}: instanced must be true`);
  if(typeof row.project!=='string'||!DATASET_ID_RE.test(row.project)) throw new Error(`${id}: invalid project`);
  const base=projectBase(documentsDir,row.project);
  const local=(value:unknown):boolean=>typeof value==='string'&&value.startsWith(base);
  if(!local(row.lib)) throw new Error(`${id}: mesh library must be project-local under ${base}`);
  if(row.libParts!==undefined&&(!Array.isArray(row.libParts)||!row.libParts.length||!row.libParts.every(local))) throw new Error(`${id}: mesh library parts must be project-local under ${base}`);
  if(row.modelChunks!==undefined){
    const models=record(row.modelChunks);
    if(!models||!Object.keys(models).length) throw new Error(`${id}: modelChunks must map each split model to its chunks`);
    const glb=(value:unknown):boolean=>local(value)&&String(value).endsWith('.glb');
    for(const [model,chunks] of Object.entries(models)){
      if(!glb(model)||!Array.isArray(chunks)||chunks.length<2||!chunks.every(glb)) throw new Error(`${id}: a split model and its chunks must be project-local GLB files under ${base}`);
    }
  }
  if(row.sceneLibraries!==undefined&&(!Array.isArray(row.sceneLibraries)||!row.sceneLibraries.length||row.sceneLibraries.some(value=>typeof value!=='string'||!SCENE_LIBRARY_RE.test(value)))) throw new Error(`${id}: sceneLibraries must name content-addressed library models`);
  if(row.matrix!==undefined&&row.matrix!==null&&row.matrix!==base+PROJECT_BASE_FILES.matrix) throw new Error(`${id}: decision tree must be project-local at ${base}${PROJECT_BASE_FILES.matrix}`);
  for(const field of ['projectLabel','label']){
    const value=row[field];
    if(typeof value!=='string'||!value.trim()) throw new Error(`${id}: missing ${field}`);
  }
  if(row.repo!==undefined&&(typeof row.repo!=='string'||!REPO_RE.test(row.repo))) throw new Error(`${id}: repo must be owner/name`);
  if(row.kitRepository!==undefined&&(typeof row.kitRepository!=='string'||!REPO_RE.test(row.kitRepository))) throw new Error(`${id}: kitRepository must be owner/name`);
  if(row.stepAdapter!==undefined&&(typeof row.stepAdapter!=='string'||!DATASET_ID_RE.test(row.stepAdapter))) throw new Error(`${id}: stepAdapter must be an adapter id`);
  if(row.recipeVersion!==undefined&&(typeof row.recipeVersion!=='string'||!RECIPE_VERSION_RE.test(row.recipeVersion))) throw new Error(`${id}: recipeVersion must be a version slug`);
  if(row.repoLicense!==undefined&&(typeof row.repoLicense!=='string'||!row.repoLicense.trim()||row.repoLicense.length>60||/[\r\n]/.test(row.repoLicense))) throw new Error(`${id}: repoLicense must be one short line`);
  if(row.description!==undefined){
    if(typeof row.description!=='string') throw new Error(`${id}: description must be a string`);
    if(row.description.length>DESCRIPTION_MAX) throw new Error(`${id}: description longer than ${DESCRIPTION_MAX} characters`);
    if(/[\r\n]/.test(row.description)) throw new Error(`${id}: description must be one line`);
  }
  if(row.generated!==undefined&&!(GENERATORS as readonly unknown[]).includes(row.generated)) throw new Error(`${id}: generated must be one of: ${GENERATORS.join(', ')}`);
  if(row.compose!==undefined){
    const compose=record(row.compose);
    if(!compose) throw new Error(`${id}: compose must be an object`);
    const unknownCompose=Object.keys(compose).filter(key=>!COMPOSE_FIELDS.has(key));
    if(unknownCompose.length) throw new Error(`${id}: compose has unknown fields: ${unknownCompose.join(', ')}`);
    for(const field of ['provides','mounts'] as const){
      const value=compose[field];
      if(value===undefined) continue;
      if(!Array.isArray(value)) throw new Error(`${id}: compose.${field} must be an array of capability names`);
      const seen=new Set<string>();
      value.forEach(name=>{
        if(typeof name!=='string'||!CAPABILITY_RE.test(name)) throw new Error(`${id}: compose.${field} capability must be <namespace>.<name>@<major>: ${JSON.stringify(name)}`);
        if(seen.has(name)) throw new Error(`${id}: compose.${field} repeats ${name}`);
        seen.add(name);
      });
    }
    if((compose.provides as string[]|undefined)?.length&&row.generated===undefined) throw new Error(`${id}: compose.provides needs a generator`);
  }
  if(row.printer!==undefined){
    const printer=record(row.printer);
    if(!printer||typeof printer.id!=='string'||!DATASET_ID_RE.test(printer.id)) throw new Error(`${id}: printer.id must be a printer id`);
    if(typeof printer.label!=='string'||!printer.label.trim()) throw new Error(`${id}: printer.label must name the printer`);
    if(!(PRINTER_ROLES as readonly unknown[]).includes(printer.role)) throw new Error(`${id}: printer.role must be one of: ${PRINTER_ROLES.join(', ')}`);
    if(printer.source!==undefined&&(typeof printer.source!=='string'||!DATASET_ID_RE.test(printer.source))) throw new Error(`${id}: printer.source must be a project id`);
    const unknownPrinter=Object.keys(printer).filter(key=>!PRINTER_FIELDS.has(key));
    if(unknownPrinter.length) throw new Error(`${id}: printer has unknown fields: ${unknownPrinter.join(', ')}`);
  }
  const derived=record(row.derived);
  if(!derived) throw new Error(`${id}: derived must be an object`);
  for(const [key,value] of Object.entries(derived)){
    if(!Object.prototype.hasOwnProperty.call(DERIVED_FILES,key)) throw new Error(`${id}: unknown derived key ${key}`);
    if(typeof value!=='boolean') throw new Error(`${id}: derived.${key} must be boolean`);
  }
}

export function checkProjectLabels(rows:Iterable<readonly [string,Row]>):void{
  const labels=new Map<string,unknown>();
  for(const [id,row] of rows){
    const project=String(row.project);
    if(!labels.has(project)) labels.set(project,row.projectLabel);
    else if(labels.get(project)!==row.projectLabel) throw new Error(`${id}: projectLabel disagrees within project ${project}`);
  }
}
