import type { Input, Name, Output } from '@humagent/contracts/operations';
import type { Actor } from '@humagent/core/access';
import { report, send } from '@humagent/core/delivery';
import {
  editDraft,
  removeDraft,
  saveDraft,
  setInstruction,
} from '@humagent/core/drafts';
import {
  clean,
  clearCompleted,
  end,
  query,
  release,
  status,
  stop,
  transfer,
} from '@humagent/core/lifecycle';
import type { ApplicationPorts } from '@humagent/core/ports';
import { view } from '@humagent/core/sessions';
import { rebind } from '@humagent/core/sources';

type UnaryName = Exclude<Name, 'wait'>;
type Handler<K extends UnaryName> = (
  ports: ApplicationPorts,
  actor: Actor,
  input: Input<K>,
) => Output<K> | Promise<Output<K>>;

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
  clearCompleted,
  rebind,
  report,
  query,
  release,
  transfer,
  view,
};
