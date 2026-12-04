import type { Input, Output } from '@humagent/contracts/operations';
import type {
  Artifact,
  Delivery,
  ItemSelector,
  OwnerSnapshot,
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

export type WriteRequest =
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
  | { readonly type: 'sweep'; readonly protected: boolean }
  | ({ readonly type: 'release' } & Pick<Input<'release'>, 'attempt'> & {
        readonly replacement?: {
          readonly id: string;
          readonly receipt: string;
        };
      })
  | {
      readonly type: 'clean';
      readonly completedOnly?: boolean;
    }
  | {
      readonly type: 'rebind';
      readonly source: Source;
      readonly title: string;
      readonly sessionKey: string;
    };

export type Write = WriteRequest & { readonly at: number };

export type WriteOf<T extends Write['type']> = Extract<Write, { type: T }>;

export type OperationWrite = WriteOf<'send' | 'confirm' | 'reply'>;

type Updated = { readonly status: 'updated'; readonly artifact: Artifact };
type WithArtifact<T> = T extends OwnerSnapshot
  ? Omit<T, keyof OwnerSnapshot> & { readonly artifact: Artifact }
  : never;

type SpecificOutcomes = {
  saveDraft: WithArtifact<Output<'saveDraft'>> & {
    readonly status: 'accepted';
  };
  confirm: WithArtifact<Output<'confirm'>>;
  send: WithArtifact<Output<'send'>>;
  reply: WithArtifact<Output<'reply'>>;
  take:
    | {
        readonly status: 'delivery';
        readonly artifact: Artifact;
        readonly delivery: FeedbackDelivery;
      }
    | { readonly status: 'waiting'; readonly artifact: Artifact };
  clean: {
    readonly status: 'cleaned';
    readonly artifact: Artifact;
    readonly removed: number;
  };
  sweep: Updated | { readonly status: 'removed' };
};

type Outcomes = SpecificOutcomes & {
  [K in Exclude<Write['type'], keyof SpecificOutcomes>]: Updated;
};

export type OutcomeOf<K extends Write['type']> = Outcomes[K];
