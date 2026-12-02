import type {
  ChangeInput,
  ChangeType,
  ChangeValues,
  Draft,
  DraftInput,
  Plugin,
  Summary,
  Target,
} from '@/plugin-api';
import type { OwnerSnapshot } from '@/protocol';
import type { SavedReview } from '@/session';
import { cloneJson } from '@/shared/json';

import { comment, COMMENT_TOOL } from './comment';
import { FORM_TOOL } from './core/keyed';
import {
  describeFields,
  type FieldEntries,
  resolveFields,
  validateFields,
} from './forms/model';
import { isPageFormAnswers } from './forms/page-form';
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
  if (!type) throw new Error('Invalid change.');
  const { value, oldValue } = change;
  const message = type.validate(value, { api: pluginApi });
  if (message !== undefined) throw new Error(message);
  return { type, values: { api: pluginApi, value, oldValue } };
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
  fields: FieldEntries | undefined,
  draft: DraftInput,
  targets: readonly Target[],
) {
  const values = fields ? validateFields(fields, draft.data) : [];
  const message = plugin?.validate?.(draft, { api: pluginApi, targets });
  if (message !== undefined) throw new Error(message);
  return values;
}

interface ValidatedReview {
  readonly editable: boolean;
  readonly changes: readonly (ValidatedChange | undefined)[];
}

function savedShape(
  plugin: Plugin | undefined,
  fields: FieldEntries | undefined,
  review: SavedReview,
): ValidatedReview {
  if (review.tool === FORM_TOOL)
    return {
      editable:
        !review.targets.length &&
        !review.changes.length &&
        isPageFormAnswers(review.data),
      changes: [],
    };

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

/** The tools of a session: the core comment, then the plugins. */
export function pluginRegistry(plugins: readonly Plugin[]) {
  const registry = new Map<string, Plugin>([[COMMENT_TOOL, comment]]);
  for (const plugin of plugins) {
    if (plugin.id === FORM_TOOL || plugin.id === COMMENT_TOOL)
      throw new Error(`The tool ID "${plugin.id}" is reserved for the core.`);
    registry.set(plugin.id, plugin);
  }
  return registry;
}

export function reviewIngress(plugins: ReadonlyMap<string, Plugin>) {
  const specs = new Map<string, FieldEntries>();
  for (const plugin of plugins.values()) {
    if (plugin.fields)
      specs.set(plugin.id, resolveFields(plugin.fields({ api: pluginApi })));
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
    summarize(plugin: Plugin, draft: DraftInput, targets: readonly Target[]) {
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
          !Number.isInteger(change.target) ||
          change.target < 0 ||
          change.target >= targets.length
        )
          throw new Error('Invalid change.');
        items.push(validated.type.describe(validated.values));
      }
      const fallback: Summary = {
        title: plugin.label,
        items,
        ...(comment ? { comment } : {}),
      };
      const { title, items: shown } =
        plugin.summary?.(payload, fallback, { api: pluginApi }) ?? fallback;
      return { title, items: shown, ...(comment ? { comment } : {}) };
    },
  };
}

export type ReviewIngress = ReturnType<typeof reviewIngress>;
