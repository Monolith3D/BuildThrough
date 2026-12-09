import { DATASETS } from './datasets.js';
import type { DatasetRow } from './datasets.js';

interface ProjectRecord {
  label:string;
  sets:string[];
  enabled?:boolean;
  description?:string;
}
type ProjectSourceRow = Pick<DatasetRow,'project'|'projectLabel'|'label'|'seq'|'description'>;

export function buildProjects(datasets:Record<string,ProjectSourceRow> = DATASETS){
  const labels:Record<string,string>={};
  const projects:Record<string,ProjectRecord>={};
  for(const [datasetId, row] of Object.entries(datasets)){
    const projectId=row.project || datasetId;
    labels[datasetId]=row.label || datasetId;
    if(!projects[projectId]){
      projects[projectId]={
        label:row.projectLabel || row.label || projectId,
        description:String(row.description || '').trim(),
        sets:[]
      };
    }
    projects[projectId].sets.push(datasetId);
  }
  return {labels, projects};
}

const BUILT=buildProjects();
export const DS_LABELS=BUILT.labels;
export const PROJECTS=BUILT.projects;
const PROJECT_KEYS=Object.keys(PROJECTS);

export function firstProjectKey(){
  return PROJECT_KEYS[0] || '';
}

export function emptyDataset():DatasetRow{
  return {
    id:'', project:'', label:'No projects', projectLabel:'No projects', seq:'',
    manifest:'', base:'', lib:'', appearances:'', materialBindings:'', faceGroups:'', smartObjects:'', derivedDir:'',
    instanced:true, empty:true,
    derived:{bom:false, provenance:false}, derivedPaths:{}
  };
}
