import type { Roles } from '@humagent/contracts/roles';

import { ensure } from '#errors';

type Agent = { readonly role: 'agent' };
export type Owner = {
  readonly role: 'owner';
  readonly artifact: string;
  readonly key: string;
};
export type Actor = Agent | Owner;

export function authorize<K extends keyof Roles>(
  { roles }: { readonly roles: Roles },
  operation: K,
  actor: Actor,
): asserts actor is Extract<Actor, { role: Roles[K] }> {
  ensure(
    roles[operation] === actor.role,
    'Operation is forbidden on this origin',
    'FORBIDDEN',
  );
}
