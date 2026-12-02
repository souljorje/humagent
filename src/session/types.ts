import type { Json } from '@/shared/json';
import type { MarkerPosition } from '@/shared/marker';

export type Role = 'owner' | 'agent';

type TextAnchor = {
  readonly start?: number;
  readonly end?: number;
  readonly quote?: string;
  readonly prefix?: string;
  readonly suffix?: string;
};

type TargetLocator = {
  readonly id?: string;
  readonly selector?: string;
  readonly text?: string;
  readonly point?: MarkerPosition;
};

export interface Target extends TargetLocator {
  readonly anchor?: TextAnchor & { readonly quote: string };
}

export type TargetInput = Target;

export interface Context {
  readonly page: string;
  readonly revision: string;
  readonly title?: string;
  readonly viewport?: {
    readonly width: number;
    readonly height: number;
    /** The `devicePixelRatio` of the page window. */
    readonly pixelRatio?: number;
  };
  readonly sourceHints?: Json;
}

export interface ChangeInput {
  /** Stable within a review, even when two changes use the same type and target. */
  readonly id: string;
  readonly type: string;
  readonly target: number;
  readonly value: Json;
  readonly oldValue?: Json;
}

export interface Change extends ChangeInput {
  /** Application order across reviews in a receipt. */
  readonly order: number;
}

export interface Summary {
  readonly title: string;
  readonly items: readonly {
    readonly label: string;
    readonly value: Json;
    readonly oldValue?: Json;
  }[];
  readonly comment?: string;
}

export interface ReviewInput {
  readonly tool: string;
  readonly targets: readonly TargetInput[];
  readonly changes: readonly ChangeInput[];
  readonly summary: Summary;
  readonly context: Context;
  readonly data?: Json;
}

export const DRAFT_EDIT_FIELDS = {
  changes: true,
  summary: true,
  data: true,
} as const;

export type DraftPatch = Partial<
  Pick<ReviewInput, keyof typeof DRAFT_EDIT_FIELDS>
>;

export interface ReviewData extends Omit<ReviewInput, 'targets'> {
  readonly targets: readonly Target[];
}

export interface Review extends Omit<ReviewData, 'changes'> {
  readonly id: string;
  readonly changes: readonly Change[];
}

export interface SavedReview extends Review {
  /** Increases each time the draft is saved or edited. */
  readonly draftVersion: number;
  readonly key?: string;
  readonly marker?: MarkerPosition;
  readonly local?: Json;
}

export interface Feedback {
  readonly id: string;
  readonly revision: string;
  readonly instruction?: string;
  readonly reviewIds: readonly string[];
  readonly deliveries: number;
}

interface Receipt {
  readonly id: string;
  readonly feedbackIds: readonly string[];
}

interface Source {
  readonly kind: 'file' | 'url';
  readonly value: string;
  readonly network: boolean;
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
export type Write = Transitions & { readonly role: Role; readonly at: number };

export interface Delivery {
  readonly status: 'feedback';
  readonly source: Pick<Source, 'kind' | 'value'>;
  readonly receipt: string;
  readonly feedback: readonly (Omit<Feedback, 'reviewIds'> & {
    readonly reviews: readonly Review[];
  })[];
}

export type SessionErrorCode =
  | 'DISCARD_REQUIRED'
  | 'DRAFT_NOT_FOUND'
  | 'EMPTY_SEND'
  | 'ENDED'
  | 'FORBIDDEN'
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
      readonly delivery?: Delivery;
    }
  | {
      readonly ok: false;
      readonly code: SessionErrorCode;
      readonly message: string;
    };
