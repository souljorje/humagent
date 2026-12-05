import type { Delivery } from '@humagent/contracts/agent';
import type {
  AgentInput,
  OwnerInput,
  OwnerOutput,
} from '@humagent/contracts/capabilities';
import type { OwnerSnapshot } from '@humagent/contracts/owner';
import type { Source } from '@humagent/contracts/primitives';
import type { Artifact } from '@humagent/contracts/stored';

export type FeedbackDelivery = Omit<Delivery, 'artifact'>;

export type { Artifact, Submission } from '@humagent/contracts/stored';

export type ArtifactDetails = Pick<
  Artifact,
  'id' | 'title' | 'source' | 'sessionKey' | 'createdAt'
>;

type AgentReviewInput<K extends 'report' | 'respond'> = Omit<
  AgentInput<K>,
  'artifact'
> & { readonly responseId: string };

type OwnerWriteName =
  | 'saveDraft'
  | 'confirm'
  | 'removeDraft'
  | 'setInstruction'
  | 'send'
  | 'reply'
  | 'withdraw';
type OwnerWriteDetails = {
  saveDraft: { readonly id: string };
  send: { readonly instructionId?: string };
};
type OwnerWrite = {
  [K in OwnerWriteName]: { readonly type: K } & OwnerInput<K> &
    (K extends keyof OwnerWriteDetails ? OwnerWriteDetails[K] : unknown);
}[OwnerWriteName];

export type WriteRequest =
  | OwnerWrite
  | { readonly type: 'claim'; readonly claim: string }
  | {
      readonly type: 'acquire';
      readonly resume: boolean;
    }
  | {
      readonly type: 'complete';
      readonly receipt: string;
      readonly claim?: string;
      readonly retentionMs: number;
    }
  | ({
      readonly type: 'report';
      readonly retentionMs: number;
    } & AgentReviewInput<'report'>)
  | ({ readonly type: 'respond' } & AgentReviewInput<'respond'>)
  | { readonly type: 'expire' }
  | ({ readonly type: 'release' } & Pick<AgentInput<'release'>, 'claim'> & {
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

type Writes = { [K in Write['type']]: Extract<Write, { type: K }> };
export type WriteOf<T extends Write['type']> = Writes[T];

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
  acquire:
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
};

type Outcomes = SpecificOutcomes & {
  [K in Exclude<Write['type'], keyof SpecificOutcomes>]: Updated;
};

export type OutcomeOf<K extends Write['type']> = Outcomes[K];
