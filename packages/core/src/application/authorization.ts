export type Agent = { readonly role: 'agent' };
export type Owner = {
  readonly role: 'owner';
  readonly artifact: string;
  readonly key: string;
};
export type Actor = Agent | Owner;
