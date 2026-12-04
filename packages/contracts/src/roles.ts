import type { Name } from './operations';

export const roles = Object.freeze({
  wait: 'agent',
  rebind: 'agent',
  report: 'agent',
  respond: 'agent',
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
  withdraw: 'owner',
  reply: 'owner',
  clearCompleted: 'owner',
  view: 'owner',
  liveView: 'owner',
} as const satisfies Record<Name | 'liveView', 'agent' | 'owner'>);

export type Roles = typeof roles;
type NamesFor<Role extends Roles[keyof Roles]> = {
  [K in Name]: Roles[K] extends Role ? K : never;
}[Name];

export type AgentName = NamesFor<'agent'>;
export type OwnerName = NamesFor<'owner'>;
