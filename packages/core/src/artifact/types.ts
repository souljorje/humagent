import type { Delivery } from '@humagent/contracts/agent';
import type {
  AgentInput,
  OwnerInput,
  OwnerOutput,
} from '@humagent/contracts/capabilities';
import type { OwnerSnapshot } from '@humagent/contracts/owner';
import type { ItemSelector, Source } from '@humagent/contracts/primitives';
import type { Artifact } from '@humagent/contracts/stored';

export type FeedbackDelivery = Omit<Delivery, 'artifact'>;

export type { Artifact, Submission } from '@humagent/contracts/stored';

export type ArtifactDetails = Pick<
  Artifact,
  'id' | 'title' | 'source' | 'sessionKey' | 'createdAt'
>;

type AgentItemInput<K extends 'report' | 'respond'> = Omit<
  AgentInput<K>,
  'artifact' | 'review' | 'instruction'
> & { readonly item: ItemSelector; readonly responseId: string };

export type WriteRequest =
  | ({
      readonly type: 'saveDraft';
      readonly id: string;
    } & OwnerInput<'saveDraft'>)
  | ({ readonly type: 'confirm' } & OwnerInput<'confirm'>)
  | ({ readonly type: 'removeDraft' } & OwnerInput<'removeDraft'>)
  | ({ readonly type: 'setInstruction' } & OwnerInput<'setInstruction'>)
  | ({ readonly type: 'send' } & OwnerInput<'send'>)
  | { readonly type: 'claim'; readonly attempt: string }
  | {
      readonly type: 'take';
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
  | ({ readonly type: 'reply' } & OwnerInput<'reply'>)
  | ({ readonly type: 'withdraw' } & OwnerInput<'withdraw'>)
  | { readonly type: 'sweep'; readonly protected: boolean }
  | ({ readonly type: 'release' } & Pick<AgentInput<'release'>, 'attempt'> & {
        readonly replacement?: string;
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
  saveDraft: WithArtifact<OwnerOutput<'saveDraft'>> & {
    readonly status: 'accepted';
  };
  confirm: WithArtifact<OwnerOutput<'confirm'>>;
  send: WithArtifact<OwnerOutput<'send'>>;
  reply: WithArtifact<OwnerOutput<'reply'>>;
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
