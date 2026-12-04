import type { Json } from './json';
import type { MarkerPosition } from './marker';
import type { Source } from './snapshots';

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
  readonly source?: Source;
  readonly viewport?: {
    readonly width: number;
    readonly height: number;
    /** The `devicePixelRatio` of the page window. */
    readonly pixelRatio?: number;
  };
}

export function ownerContext({
  page,
  revision,
  title,
  viewport,
}: Context): ReviewInput['context'] {
  return {
    page,
    revision,
    ...(title === undefined ? {} : { title }),
    ...(viewport === undefined ? {} : { viewport }),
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
  readonly context: Omit<Context, 'source'>;
  readonly data?: Json;
  readonly relatedTo?: string;
}

export interface ReviewData extends Omit<ReviewInput, 'targets' | 'context'> {
  readonly targets: readonly Target[];
  readonly context: Context;
}

export interface Review extends Omit<ReviewData, 'changes'> {
  readonly id: string;
  readonly changes: readonly Change[];
}

export interface SavedReview extends Review {
  /** Increases each time the draft is saved or edited. */
  readonly draftVersion: number;
  readonly confirmationId?: string;
  readonly key?: string;
  readonly marker?: MarkerPosition;
  readonly local?: Json;
}

export const OUTCOME_LABELS = {
  completed: 'Completed',
  'needs-input': 'Needs input',
  failed: 'Failed',
} as const;

export type OutcomeState = keyof typeof OUTCOME_LABELS;

export interface Outcome {
  readonly state: OutcomeState;
  readonly note?: string;
}

export interface Progress {
  readonly total: number;
  readonly reported: number;
}

export interface AcceptedReview extends SavedReview {
  readonly outcome?: Outcome;
}

export interface InstructionResult {
  readonly submission: string;
  readonly instruction: string;
  readonly outcome?: Outcome;
}

export interface DraftVersion {
  readonly id: string;
  readonly version: number;
}

export const FEEDBACK_MODES = ['collect', 'live'] as const;
export type FeedbackMode = (typeof FEEDBACK_MODES)[number];

export interface Confirmation {
  readonly operation: string;
  readonly mode: FeedbackMode;
  readonly previous?: DraftVersion;
  readonly review: ReviewInput;
}

export interface AcceptanceIntent {
  readonly operation: string;
  readonly revision: string;
  readonly checked: readonly DraftVersion[];
  readonly instructionVersion: number;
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

export function continueChanges(
  changes: readonly ChangeInput[],
  previous: readonly ChangeInput[],
): readonly ChangeInput[] {
  const byId = new Map(previous.map((change) => [change.id, change]));
  return changes.map((change) => {
    const before = byId.get(change.id);
    if (before?.type !== change.type || before.target !== change.target)
      return change;
    const { oldValue: _, ...after } = change;
    return before.oldValue === undefined
      ? after
      : { ...after, oldValue: before.oldValue };
  });
}

export function changeInput({
  id,
  type,
  target,
  value,
  oldValue,
}: ChangeInput): ChangeInput {
  return {
    id,
    type,
    target,
    value,
    ...(oldValue === undefined ? {} : { oldValue }),
  };
}
