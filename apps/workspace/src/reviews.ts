import type { OwnerDraft } from '@humagent/contracts/owner';
import type { Target } from '@humagent/contracts/review';
import type { OwnerSnapshot } from '@humagent/contracts/wire';
import {
  changeInput,
  cloneJson,
  errorMessage,
  hasValidChangeTargets,
} from '@humagent/shared';

import { FORM_TOOL } from '#workspace/core/keyed';
import {
  describeFields,
  type FieldEntries,
  resolveFields,
  validateFields,
} from '#workspace/forms/model';
import { isPageFormAnswers } from '#workspace/forms/page-form';
import { INVALID_CHANGE, pluginApi } from '#workspace/page/changes';
import type {
  ChangeInput,
  ChangeType,
  ChangeValues,
  Draft,
  DraftInput,
  Plugin,
  Summary,
} from '#workspace/plugin-api';

import { comment, COMMENT_TOOL } from './comment';

interface ValidatedChange {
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
  if (!type) throw new Error(INVALID_CHANGE);
  const { value, oldValue } = change;
  const message = type.validate(value, { api: pluginApi });
  if (message !== undefined) throw new Error(message);
  return { type, values: { api: pluginApi, value, oldValue } };
}

export function draftForView(draft: OwnerDraft): Draft {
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
  review: OwnerDraft,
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

/** The message for an error that plugin code throws. */
export function pluginFailure(label: string, cause: unknown) {
  return `${label}: ${errorMessage(cause) || 'The tool failed.'}`;
}

/** The tools of a session: the core comment, then the plugins. Each ID and each trigger belongs to one tool. */
export function pluginRegistry(plugins: readonly Plugin[]) {
  const registry = new Map<string, Plugin>([[COMMENT_TOOL, comment]]);
  const triggers = new Map<string, string>();
  for (const plugin of plugins) {
    if (plugin.id === FORM_TOOL || plugin.id === COMMENT_TOOL)
      throw new Error(`The tool ID "${plugin.id}" is reserved for the core.`);
    if (registry.has(plugin.id))
      throw new Error(`Two tools use the ID "${plugin.id}".`);
    const other = plugin.trigger && triggers.get(plugin.trigger);
    if (other)
      throw new Error(
        `The tools "${other}" and "${plugin.id}" use the same trigger.`,
      );
    if (plugin.trigger) triggers.set(plugin.trigger, plugin.id);
    registry.set(plugin.id, plugin);
  }
  return registry;
}

const UNUSABLE: ValidatedReview = { editable: false, changes: [] };

export function reviewIngress(plugins: ReadonlyMap<string, Plugin>) {
  const specs = new Map<string, FieldEntries>();
  // A plugin whose fields fail keeps its drafts without previews and shows the error when it opens.
  const failures = new Map<string, string>();
  for (const plugin of plugins.values()) {
    try {
      if (plugin.fields)
        specs.set(plugin.id, resolveFields(plugin.fields({ api: pluginApi })));
    } catch (cause) {
      failures.set(plugin.id, pluginFailure(plugin.label, cause));
    }
  }
  const validated = new WeakMap<OwnerDraft, ValidatedReview>();
  let previous = new Map<string, OwnerDraft>();
  return {
    fields: (plugin: Plugin) => specs.get(plugin.id),
    failure: (plugin: Plugin) => failures.get(plugin.id),
    label: (tool: string) => plugins.get(tool)?.label ?? tool,
    accept({ artifact }: OwnerSnapshot) {
      const next = new Map<string, OwnerDraft>();
      for (const review of [...artifact.pending, ...artifact.sent]) {
        const old = previous.get(review.id);
        const shape = failures.has(review.tool)
          ? UNUSABLE
          : (old?.draftVersion === review.draftVersion && validated.get(old)) ||
            savedShape(
              plugins.get(review.tool),
              specs.get(review.tool),
              review,
            );
        validated.set(review, shape);
        next.set(review.id, review);
      }
      previous = next;
    },
    changes: (review: OwnerDraft) => validated.get(review)?.changes ?? [],
    proposedChanges(
      plugin: Plugin,
      changes: readonly ChangeInput[],
      targets: readonly Target[],
    ) {
      const copy = cloneJson(changes);
      if (!hasValidChangeTargets({ changes: copy, targets }))
        throw new Error('Invalid change target.');
      return {
        changes: copy,
        validated: copy.map((change) => validateChange(plugin, change)),
      };
    },
    editable: (review: OwnerDraft) => !!validated.get(review)?.editable,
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
      if (!hasValidChangeTargets({ changes: payload.changes, targets }))
        throw new Error(INVALID_CHANGE);
      for (const change of payload.changes) {
        const validated = validateChange(plugin, change);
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
