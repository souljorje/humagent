import type { Artifact, Delivery } from '@humagent/contracts/schemas';
import type {
  AcceptanceIntent,
  Confirmation,
  FeedbackMode,
  Json,
  MarkerPosition,
  Outcome,
  ReviewInput,
  Source,
} from '@humagent/contracts/values';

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

export interface Report {
  readonly attempt: string;
  readonly receipt: string;
  readonly review?: string;
  readonly instruction?: string;
  readonly outcome: Outcome;
}

type Transitions =
  | {
      readonly type: 'saveDraft';
      readonly id: string;
      readonly review: ReviewInput;
      readonly key?: string;
      readonly marker?: MarkerPosition;
      readonly local?: Json;
    }
  | ({ readonly type: 'confirm' } & Confirmation)
  | { readonly type: 'setMode'; readonly mode: FeedbackMode }
  | { readonly type: 'removeDraft'; readonly id: string }
  | { readonly type: 'setInstruction'; readonly instruction: string }
  | ({ readonly type: 'send' } & AcceptanceIntent)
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
    }
  | ({ readonly type: 'report' } & Report)
  | { readonly type: 'release'; readonly attempt: string; readonly to?: string }
  | { readonly type: 'end'; readonly discard?: boolean }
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

export type ArtifactErrorCode =
  | 'DRAFT_NOT_FOUND'
  | 'EMPTY_SEND'
  | 'ENDED'
  | 'INVALID_INPUT'
  | 'INVALID_SELECTION'
  | 'OPERATION_CONFLICT'
  | 'SESSION_FULL'
  | 'STALE_ATTEMPT'
  | 'STALE_DRAFT'
  | 'STALE_MODE'
  | 'STALE_RECEIPT';

export type Result =
  | {
      readonly ok: true;
      readonly artifact: Artifact | null;
      readonly reviewId?: string;
      readonly submission?: string;
      readonly delivery?: FeedbackDelivery;
    }
  | {
      readonly ok: false;
      readonly code: ArtifactErrorCode;
      readonly message: string;
    };
