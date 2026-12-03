import type { Input, Name, Output } from '@humagent/contracts/operations';
import type { Actor } from '@humagent/core/access';
import { send } from '@humagent/core/delivery';
import {
  editDraft,
  removeDraft,
  saveDraft,
  setInstruction,
} from '@humagent/core/drafts';
import { clean, end, endSession, status, stop } from '@humagent/core/lifecycle';
import type { ApplicationPorts } from '@humagent/core/ports';
import { view } from '@humagent/core/sessions';

type UnaryName = Exclude<Name, 'wait'>;
type Handler<K extends UnaryName> = (
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<K>,
) => Output<K>;

export const handlers: { [K in UnaryName]: Handler<K> } = {
  status,
  end,
  clean,
  stop,
  saveDraft,
  editDraft,
  removeDraft,
  setInstruction,
  send,
  endSession,
  view,
};
