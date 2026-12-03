import { OWNER_KEY_HEADER } from '@humagent/contracts/wire';

import { unary } from './request';

export function createOwnerClient(origin: string, key: string) {
  const config = { origin, authorization: { [OWNER_KEY_HEADER]: key } };
  return {
    view: unary(config, 'view'),
    saveDraft: unary(config, 'saveDraft'),
    editDraft: unary(config, 'editDraft'),
    removeDraft: unary(config, 'removeDraft'),
    setInstruction: unary(config, 'setInstruction'),
    send: unary(config, 'send'),
    clearCompleted: unary(config, 'clearCompleted'),
  };
}

export type OwnerClient = ReturnType<typeof createOwnerClient>;
