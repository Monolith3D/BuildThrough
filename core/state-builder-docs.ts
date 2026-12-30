import type { BuilderCopyDocument } from './builder-copy.ts';
import type { FormDocument } from './form.ts';
import type { BuilderDeliverables, BuilderFailure } from './state.ts';
import { generation, type Lease } from './state-lease.ts';
import { stateOwner } from './state.ts';

interface BuilderDocsFields {
  FORM: FormDocument | null;
  BUILDER_COPY: BuilderCopyDocument;
  INTRO: import('./introduction.ts').IntroductionDocument | null;
  PRIMER: import('./primer.ts').PrimerDocument | null;
  _deliv: BuilderDeliverables | null;
  _delivFailures: Record<string, BuilderFailure>;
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
