import type { Input } from '@humagent/contracts/operations';
import type {
  Artifact,
  Delivery,
  Outcome,
  Source,
} from '@humagent/contracts/schemas';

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

export type Report = Omit<Input<'report'>, 'artifact' | keyof Outcome> & {
  readonly outcome: Outcome;
};

type Transitions =
  | ({ readonly type: 'saveDraft'; readonly id: string } & Input<'saveDraft'>)
  | ({ readonly type: 'confirm' } & Input<'confirm'>)
  | ({ readonly type: 'setMode' } & Input<'setMode'>)
  | ({ readonly type: 'removeDraft' } & Input<'removeDraft'>)
  | ({ readonly type: 'setInstruction' } & Input<'setInstruction'>)
  | ({ readonly type: 'send' } & Input<'send'>)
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
  | ({ readonly type: 'release' } & Pick<Input<'release'>, 'attempt'> &
      Partial<Pick<Input<'transfer'>, 'to'>>)
  | ({ readonly type: 'end' } & Pick<Input<'end'>, 'discard'>)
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

export interface Result {
  readonly artifact: Artifact | null;
  readonly reviewId?: string;
  readonly submission?: string;
  readonly delivery?: FeedbackDelivery;
}
