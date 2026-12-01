import type { Json, ObjectValue } from '@/shared/json';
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
  /** Only missing targets are marked at Send. */
  readonly found?: false;
};

export type TargetInput = TargetLocator & {
  readonly anchor?: TextAnchor & { readonly quote: string };
  readonly elementKey?: never;
  readonly uniqueText?: never;
  readonly textNode?: never;
};

export interface Target extends TargetLocator {
  readonly anchor?: TextAnchor & ObjectValue;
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

export interface Receipt {
  readonly id: string;
  readonly feedbackIds: readonly string[];
}

export interface Source {
  readonly kind: 'file' | 'url';
  readonly value: string;
  readonly network: boolean;
}

export interface SessionDetails {
  readonly id: string;
  readonly title: string;
  readonly source: Source;
  /** Retained when migrating an owner's existing link. */
  readonly sessionKey?: string;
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
        readonly draftVersion: number;
        /** Unlisted target indexes are unknown when the lookup is partial. */
        readonly partial?: true;
        readonly unresolved: readonly number[];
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
}

export type Result =
  | {
      readonly ok: true;
      readonly session: Session | null;
      readonly reviewId?: string;
      readonly delivery?: Delivery;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };
