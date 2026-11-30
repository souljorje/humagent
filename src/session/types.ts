import type { Source } from '@/shared/feedback';
import type { Json, ObjectValue } from '@/shared/json';
import type { MarkerPosition } from '@/shared/marker';

export type Role = 'owner' | 'agent';

export interface Target {
  readonly id?: string;
  readonly selector?: string;
  readonly text?: string;
  readonly anchor?: {
    readonly start?: number;
    readonly end?: number;
    readonly quote?: string;
    readonly prefix?: string;
    readonly suffix?: string;
  } & ObjectValue;
  readonly point?: MarkerPosition;
  /** Only missing targets are marked at Send. */
  readonly found?: false;
  /** Keep locator details such as a migrated text-node index. */
  readonly [field: string]: Json | undefined;
}

export interface Context {
  readonly page: string;
  readonly revision: string;
  readonly title?: string;
  readonly viewport?: {
    readonly width: number;
    readonly height: number;
    readonly zoom?: number;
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
  readonly targets: readonly Target[];
  readonly changes: readonly ChangeInput[];
  readonly summary: Summary;
  readonly context: Context;
  readonly data?: Json;
}

export interface Review extends Omit<ReviewInput, 'changes'> {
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

export interface Receipt {
  readonly id: string;
  readonly feedbackIds: readonly string[];
  readonly started: boolean;
}

export interface SessionDetails {
  readonly id: string;
  readonly title: string;
  readonly source: Source;
  /** Retained when migrating an owner's existing link. */
  readonly sessionKey?: string;
  readonly pagePath?: string;
  /** Milliseconds since the Unix epoch. */
  readonly createdAt: number;
}

export interface Session extends SessionDetails {
  readonly ended: boolean;
  readonly lastWriteAt: number;
  readonly reviews: readonly SavedReview[];
  readonly instruction: string;
  readonly feedback: readonly Feedback[];
  readonly receipt?: Receipt;
  readonly completedReceipts: readonly string[];
  readonly supersededReceipts: readonly string[];
  readonly changeOrder: number;
}

export interface PageResolution {
  readonly page: string;
  /** The revision of the document the caller searched. */
  readonly revision: string;
  readonly reviews: Readonly<
    Record<
      string,
      {
        /** The draft's recorded revision when the caller resolved its targets. */
        readonly revision: string;
        /** Results by target index. A missing or stale result is unresolved. */
        readonly targets: readonly {
          readonly target: Target;
          readonly found: boolean;
        }[];
      }
    >
  >;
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
      readonly patch: Partial<Omit<ReviewInput, 'tool'>>;
    }
  | { readonly type: 'removeDraft'; readonly id: string }
  | { readonly type: 'setInstruction'; readonly instruction: string }
  | {
      readonly type: 'send';
      readonly id: string;
      readonly revision: string;
      readonly checked: readonly string[];
      readonly resolution?: PageResolution;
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
  /** Application order across all reviews in this receipt. */
  readonly changeOrder: readonly {
    readonly reviewId: string;
    readonly changeId: string;
  }[];
}

export type Result =
  | {
      readonly ok: true;
      readonly session: Session | null;
      readonly reviewId?: string;
      readonly delivery?: Delivery;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };
