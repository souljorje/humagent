import type { Role } from '@humagent/contracts/values';

import { ensure } from './errors';

type Agent = { readonly role: 'agent' };
export type Owner = {
  readonly role: 'owner';
  readonly artifact: string;
  readonly key: string;
};
export type Actor = Agent | Owner;

export const roles = {
  wait: 'agent',
  rebind: 'agent',
  report: 'agent',
  transfer: 'agent',
  release: 'agent',
  query: 'agent',
  status: 'agent',
  end: 'agent',
  clean: 'agent',
  stop: 'agent',
  saveDraft: 'owner',
  confirm: 'owner',
  setMode: 'owner',
  removeDraft: 'owner',
  setInstruction: 'owner',
  send: 'owner',
  clearCompleted: 'owner',
  view: 'owner',
  liveView: 'owner',
} as const satisfies Record<string, Role>;

type Operation = keyof typeof roles;

export type AgentName<WireName extends string> = Extract<
  WireName,
  { [K in Operation]: (typeof roles)[K] extends 'agent' ? K : never }[Operation]
>;

export function authorize<K extends Operation>(
  operation: K,
  actor: Actor,
): asserts actor is Extract<Actor, { role: (typeof roles)[K] }> {
  ensure(
    roles[operation] === actor.role,
    'FORBIDDEN',
    'Operation is forbidden on this origin',
  );
}
