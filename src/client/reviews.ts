import type {
  ChangeInput,
  ChangeType,
  ChangeValues,
  Draft,
  DraftInput,
  FormSpec,
  Plugin,
  Summary,
  Target,
} from '@/plugin-api';
import type { OwnerSnapshot } from '@/protocol';
import type { SavedReview } from '@/session';
import { cloneJson } from '@/shared/json';
import { describeFields, validateFields } from './forms/model';
import { changeInput, pluginApi } from './page/changes';

export interface ValidatedChange {
  readonly type: ChangeType;
  readonly values: ChangeValues;
}

function validateChange(plugin: Plugin | undefined, change: ChangeInput) {
  const builtIn: Readonly<Record<string, ChangeType>> = pluginApi.changes;
  const types = plugin?.changes;
  const name = change.type;
  const type = Object.hasOwn(builtIn, name)
    ? builtIn[name]
    : types && Object.hasOwn(types, name)
      ? types[name]
      : undefined;
  const { value, oldValue } = change;
  const values = { api: pluginApi, value, oldValue };
  if (type?.validate(value, values)) return { type, values };
}

export function draftForView(draft: SavedReview): Draft {
  return {
    id: draft.id,
    changes: draft.changes.map(changeInput),
    data: draft.data,
    comment: draft.summary.comment,
  };
}

function validateDraft(
  plugin: Plugin | undefined,
  fields: FormSpec | undefined,
  draft: DraftInput,
  targets: readonly Target[],
) {
  const values = fields ? validateFields(fields, draft.data) : [];
  const message = plugin?.validate?.(draft, { api: pluginApi, targets });
  if (message) throw new Error(message);
  return values;
}

interface ValidatedReview {
  readonly editable: boolean;
  readonly changes: readonly (ValidatedChange | undefined)[];
}

function savedShape(
  plugin: Plugin | undefined,
  fields: FormSpec | undefined,
  review: SavedReview,
): ValidatedReview {
  try {
    validateDraft(plugin, fields, draftForView(review), review.targets);
  } catch {
    return { editable: false, changes: [] };
  }
  const changes = review.changes.map((change) => {
    try {
      return validateChange(plugin, change);
    } catch {
      return undefined;
    }
  });
  return { editable: changes.every(Boolean), changes };
}

export function reviewIngress(plugins: ReadonlyMap<string, Plugin>) {
  const specs = new Map<string, FormSpec>();
  for (const { id, fields } of plugins.values()) {
    if (fields)
      specs.set(
        id,
        typeof fields === 'function' ? fields({ api: pluginApi }) : fields,
      );
  }
  const validated = new WeakMap<SavedReview, ValidatedReview>();
  let previous = new Map<string, SavedReview>();
  return {
    fields: (plugin: Plugin) => specs.get(plugin.id),
    accept({ session }: OwnerSnapshot) {
      const next = new Map<string, SavedReview>();
      for (const review of [...session.pending, ...session.sent]) {
        const old = previous.get(review.id);
        const shape =
          (old?.draftVersion === review.draftVersion && validated.get(old)) ||
          savedShape(plugins.get(review.tool), specs.get(review.tool), review);
        validated.set(review, shape);
        next.set(review.id, review);
      }
      previous = next;
    },
    changes: (review: SavedReview) => validated.get(review)?.changes ?? [],
    editable: (review: SavedReview) => !!validated.get(review)?.editable,
    summarize(
      plugin: Plugin,
      draft: DraftInput,
      targets: readonly Target[],
      proposed?: Omit<Summary, 'comment'>,
    ) {
      const { data, changes = [], comment } = draft;
      const payload = cloneJson({
        changes,
        ...(data === undefined ? {} : { data }),
        ...(comment ? { comment } : {}),
      });
      const items = describeFields(
        validateDraft(plugin, specs.get(plugin.id), payload, targets),
      );
      for (const change of payload.changes) {
        const validated = validateChange(plugin, change);
        if (
          !validated ||
          !Number.isInteger(change.target) ||
          change.target < 0 ||
          change.target >= targets.length
        )
          throw new Error('Invalid change.');
        items.push(validated.type.describe(validated.values));
      }
      const fallback: Summary = {
        ...(proposed ?? { title: plugin.label, items }),
        ...(comment ? { comment } : {}),
      };
      const { title, items: shown } =
        plugin.summary?.(payload, fallback, { api: pluginApi }) ?? fallback;
      return { title, items: shown, ...(comment ? { comment } : {}) };
    },
  };
}

export type ReviewIngress = ReturnType<typeof reviewIngress>;
