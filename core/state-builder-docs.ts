import type { BuilderCopyDocument, BuilderCopyLoadStatus } from './builder-copy.js';
import type { BuilderProjectDocument } from './builder-project.js';
import type { FormDocument, FormLoadStatus } from './form.js';
import type { BuilderDeliverables, BuilderFailure } from './state.js';
import { generation, type Lease } from './state-lease.js';
import { stateOwner } from './state.js';

interface BuilderDocsFields {
  BUILDER_PROJECT: BuilderProjectDocument;
  FORM: FormDocument | null;
  _formLoadStatus: FormLoadStatus;
  BUILDER_COPY: BuilderCopyDocument;
  _builderCopyLoadStatus: BuilderCopyLoadStatus;
  INTRO: import('./introduction.js').IntroductionDocument | null;
  PRIMER: import('./primer.js').PrimerDocument | null;
  _builderProjectStaticFallback: boolean;
  _deliv: BuilderDeliverables | null;
  _delivFailures: Record<string, BuilderFailure>;
  builderCopyLoadError: unknown;
  formLoadError: unknown;
}

const owner = stateOwner<BuilderDocsFields>();
export const BUILDER_DOCS_STATE: Readonly<BuilderDocsFields> = owner.state;
export const setBuilderDocs = owner.set;

const formLoads = generation();
const copyLoads = generation();
const introductionLoads = generation();
export function beginFormLoad(): Lease {
  return formLoads.begin();
}
export function beginBuilderCopyLoad(): Lease {
  return copyLoads.begin();
}
export function beginIntroductionLoad(): Lease {
  return introductionLoads.begin();
}
