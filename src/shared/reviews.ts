import type { Json } from '@/shared/json';
import type { MarkerPosition } from '@/shared/marker';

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

export function hasValidChangeTargets({
  changes,
  targets,
}: Pick<ReviewInput, 'changes' | 'targets'>) {
  return changes.every(
    ({ target }) =>
      Number.isInteger(target) && target >= 0 && target < targets.length,
  );
}
