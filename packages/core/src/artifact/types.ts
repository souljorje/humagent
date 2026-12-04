import type { Input } from '@humagent/contracts/operations';
import type {
  Artifact,
  Delivery,
  ItemSelector,
  Source,
} from '@humagent/contracts/schemas';

export type FeedbackDelivery = Omit<Delivery, 'artifact'>;

export type {
  Artifact,
  Membership,
  Receipt,
  Submission,
} from '@humagent/contracts/schemas';

export type ArtifactDetails = Pick<
  Artifact,
  'id' | 'title' | 'source' | 'sessionKey' | 'createdAt'
>;

type AgentItemInput<K extends 'report' | 'respond'> = Omit<
  Input<K>,
  'artifact' | 'review' | 'instruction'
> & { readonly item: ItemSelector; readonly responseId: string };

type Transitions =
  | ({ readonly type: 'saveDraft'; readonly id: string } & Input<'saveDraft'>)
  | ({ readonly type: 'confirm' } & Input<'confirm'>)
  | ({ readonly type: 'setMode' } & Input<'setMode'>)
  | ({ readonly type: 'removeDraft' } & Input<'removeDraft'>)
  | ({ readonly type: 'setInstruction' } & Input<'setInstruction'>)
  | ({ readonly type: 'send' } & Input<'send'>)
  | { readonly type: 'claim'; readonly attempt: string }
  | {
      readonly type: 'take';
      readonly receipt: string;
      readonly resume: boolean;
    }
  | {
      readonly type: 'complete';
      readonly receipt: string;
      readonly attempt?: string;
      readonly retentionMs: number;
    }
  | ({
      readonly type: 'report';
      readonly retentionMs: number;
    } & AgentItemInput<'report'>)
  | ({ readonly type: 'respond' } & AgentItemInput<'respond'>)
  | ({ readonly type: 'reply' } & Input<'reply'>)
  | ({ readonly type: 'withdraw' } & Input<'withdraw'>)
  | { readonly type: 'expire' }
  | ({ readonly type: 'release' } & Pick<Input<'release'>, 'attempt'> & {
        readonly replacement?: {
          readonly id: string;
          readonly receipt: string;
        };
      })
  | ({ readonly type: 'end' } & Pick<Input<'end'>, 'discard'>)
  | {
      readonly type: 'clean';
      readonly completedOnly?: boolean;
      readonly waiting?: boolean;
    }
  | {
      readonly type: 'rebind';
      readonly source: Source;
      readonly title: string;
      readonly sessionKey: string;
    }
  | { readonly type: 'open' };

export type Write = Transitions & { readonly at: number };

export type WriteOf<T extends Write['type']> = Extract<Write, { type: T }>;

export interface Result {
  readonly artifact: Artifact | null;
  readonly alreadyProcessed?: true;
  readonly reviewId?: string;
  readonly submission?: string;
  readonly delivery?: FeedbackDelivery;
}
