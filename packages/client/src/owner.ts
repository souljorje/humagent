import { OWNER_KEY_HEADER } from '@humagent/contracts/wire';

import { rpcClient } from './request';

export function createOwnerClient(origin: string, key: string) {
  const {
    view,
    saveDraft,
    confirm,
    setMode,
    removeDraft,
    setInstruction,
    send,
    clearCompleted,
  } = rpcClient(origin, { [OWNER_KEY_HEADER]: key });
  return {
    view,
    saveDraft,
    confirm,
    setMode,
    removeDraft,
    setInstruction,
    send,
    clearCompleted,
  };
}

export type OwnerClient = ReturnType<typeof createOwnerClient>;
