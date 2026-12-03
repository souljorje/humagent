import type { Actor } from '@/application/access';
import { send } from '@/application/delivery';
import {
  editDraft,
  removeDraft,
  saveDraft,
  setInstruction,
} from '@/application/drafts';
import { clean, end, endSession, status, stop } from '@/application/lifecycle';
import type { ApplicationPorts } from '@/application/ports';
import { view } from '@/application/sessions';
import type { Input, Name, Output } from '@/protocol/operations';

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
