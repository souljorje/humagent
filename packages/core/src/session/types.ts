import type { Delivery } from '@humagent/contracts/schemas';
import type {
  AcceptanceIntent,
  AcceptedReview,
  Confirmation,
  DraftVersion,
  FeedbackMode,
  Json,
  MarkerPosition,
  Outcome,
  ReviewInput,
  SavedReview,
  Source,
} from '@humagent/contracts/values';

export type FeedbackDelivery = Omit<Delivery, 'session'>;

export interface Submission {
  readonly id: string;
  readonly revision: string;
  readonly intent:
    | Omit<AcceptanceIntent, 'operation' | 'revision'>
    | { readonly kind: 'live'; readonly previous?: DraftVersion };
  readonly source: Source;
  readonly reviews: readonly AcceptedReview[];
  readonly instruction?: {
    readonly text: string;
    readonly outcome?: Outcome;
    readonly cleared?: true;
  };
}

export interface Membership {
  readonly submission: string;
  readonly reviews: readonly string[];
  readonly instruction: boolean;
}

export interface Receipt {
  readonly id: string;
  readonly items: readonly Membership[];
}

export interface ProcessingAttempt {
  readonly id: string;
  readonly receipts: readonly Receipt[];
}

export interface ArtifactDetails {
  readonly id: string;
  readonly title: string;
  readonly source: Source;
  readonly sessionKey: string;
  readonly createdAt: number;
}

export interface Artifact extends ArtifactDetails {
  readonly ended: boolean;
  readonly mode: FeedbackMode;
  readonly version: number;
  readonly lastWriteAt: number;
  readonly drafts: readonly SavedReview[];
  readonly instruction: string;
  readonly instructionVersion: number;
  readonly submissions: readonly Submission[];
  readonly attempt?: ProcessingAttempt;
  readonly retiredAttempts: readonly string[];
  readonly changeOrder: number;
}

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

export type SessionErrorCode =
  | 'ATTEMPT_CONFLICT'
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
      readonly code: SessionErrorCode;
      readonly message: string;
    };
