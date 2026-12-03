import type { Delivery } from '@humagent/contracts/schemas';
import type {
  DraftPatch,
  Feedback,
  Json,
  MarkerPosition,
  ReviewInput,
  SavedReview,
  Source,
} from '@humagent/contracts/values';

export type FeedbackDelivery = Omit<Delivery, 'session'>;

interface Receipt {
  readonly id: string;
  readonly feedbackIds: readonly string[];
}

export interface SessionDetails {
  readonly id: string;
  readonly title: string;
  readonly source: Source;
  readonly sessionKey: string;
  /** Milliseconds since the Unix epoch. */
  readonly createdAt: number;
}

export interface Session extends SessionDetails {
  readonly ended: boolean;
  readonly version: number;
  readonly lastWriteAt: number;
  readonly reviews: readonly SavedReview[];
  readonly instruction: string;
  readonly feedback: readonly Feedback[];
  readonly receipt?: Receipt;
  readonly completedReceipts: readonly string[];
  readonly supersededReceipts: readonly string[];
  readonly changeOrder: number;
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
  | {
      readonly type: 'editDraft';
      readonly id: string;
      readonly draftVersion: number;
      readonly patch: DraftPatch;
    }
  | { readonly type: 'removeDraft'; readonly id: string }
  | { readonly type: 'setInstruction'; readonly instruction: string }
  | {
      readonly type: 'send';
      readonly id: string;
      readonly revision: string;
      readonly checked: readonly string[];
    }
  | { readonly type: 'take'; readonly receipt: string }
  | { readonly type: 'complete'; readonly receipt: string }
  | { readonly type: 'end'; readonly discard?: boolean }
  | { readonly type: 'clean' };

/** The caller supplies a fresh ID for each new record and the time in epoch milliseconds. */
export type Write = Transitions & { readonly at: number };

export type SessionErrorCode =
  | 'DISCARD_REQUIRED'
  | 'DRAFT_NOT_FOUND'
  | 'EMPTY_SEND'
  | 'ENDED'
  | 'INVALID_INPUT'
  | 'INVALID_SELECTION'
  | 'SESSION_FULL'
  | 'STALE_DRAFT'
  | 'STALE_RECEIPT';

export type Result =
  | {
      readonly ok: true;
      readonly session: Session | null;
      readonly reviewId?: string;
      readonly delivery?: FeedbackDelivery;
    }
  | {
      readonly ok: false;
      readonly code: SessionErrorCode;
      readonly message: string;
    };
