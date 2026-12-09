import { NamedError } from './errors.ts';

export class AuthorizationError extends NamedError {}

export interface Actor {
  readonly actorId: string;
  readonly role: string;
  readonly isMaintainer: boolean;
}

export const LOCAL_ACTOR: Actor = Object.freeze({ actorId: 'local-maintainer', role: 'maintainer', isMaintainer: true });
