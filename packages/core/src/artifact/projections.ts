import type {
  AgentItem,
  AgentView,
  QueryResult,
  SubmissionContext,
} from '@humagent/contracts/agent';
import type { AgentInput } from '@humagent/contracts/capabilities';
import type { OwnerItem, OwnerView } from '@humagent/contracts/owner';
import type { AgentState } from '@humagent/contracts/primitives';
import type { DraftReview, StoredItem } from '@humagent/contracts/stored';
import { ITEM_STATES } from '@humagent/shared';

import { isWithdrawable, retainedItems } from './items';
import {
  hasPendingItems,
  hasUnfinishedReceipts,
  processingItems,
  receiptId,
} from './receipts';
import type { Artifact, FeedbackDelivery } from './types';

function stateView({ state }: StoredItem): AgentItem['state'] {
  if (state.kind === 'processing') return { kind: state.kind };
  if (state.kind === 'blocked') {
    const { acquisition: _, ...blocked } = state;
    return blocked;
  }
  return state;
}

function itemView(item: StoredItem): AgentItem {
  const { id, submission, kind, conversation, content } = item;
  const envelope = { id, submission, conversation, state: stateView(item) };
  return kind === 'instruction'
    ? {
        ...envelope,
        kind,
        content: item.state.kind === 'withdrawn' ? {} : content,
      }
    : { ...envelope, kind, draftVersion: item.draftVersion, content };
}

function ownerItemView(item: StoredItem): OwnerItem {
  return {
    ...itemView(item),
    withdrawable: isWithdrawable(item),
    ...(item.kind === 'review' && item.marker ? { marker: item.marker } : {}),
  };
}

function agentItemView(item: StoredItem): AgentItem {
  const view = itemView(item);
  if (view.kind === 'instruction') return view;
  const { content } = view;
  return {
    ...view,
    content: {
      ...content,
      changes: content.changes.toSorted((a, b) => a.order - b.order),
    },
  };
}

function progressOf(items: readonly StoredItem[]) {
  const counts = Object.fromEntries(
    ITEM_STATES.map((state) => [state, 0]),
  ) as Record<(typeof ITEM_STATES)[number], number>;
  let needsAttention = 0;
  let waiting = 0;
  for (const { state } of items) {
    counts[state.kind]++;
    if (state.kind === 'blocked') {
      if (state.humanRequired) needsAttention++;
      else waiting++;
    }
  }
  return { ...counts, total: items.length, needsAttention, waiting };
}

function sourceOf({ source }: Artifact) {
  return { kind: source.kind, value: source.value };
}

function detailsOf(artifact: Artifact) {
  const { id, title, createdAt, instruction } = artifact;
  return {
    id,
    title,
    createdAt,
    instruction,
    source: sourceOf(artifact),
  };
}

function ownerDraft({ content, ...envelope }: DraftReview) {
  return { ...envelope, ...content };
}

function summarizeSubmissions(
  artifact: Artifact,
  items: readonly StoredItem[],
) {
  const groups = Map.groupBy(items, ({ submission }) => submission);
  return artifact.submissions.flatMap(({ id, revision }) => {
    const group = groups.get(id);
    return group
      ? [
          {
            id,
            revision,
            itemIds: group.map((item) => item.id),
            progress: progressOf(group),
          },
        ]
      : [];
  });
}

export function ownerView(artifact: Artifact, at: number): OwnerView {
  const items = retainedItems(artifact, at).toArray();
  return {
    ...detailsOf(artifact),
    instructionVersion: artifact.instructionVersion,
    progress: progressOf(items),
    submissions: summarizeSubmissions(artifact, items),
    pending: artifact.drafts.map(ownerDraft),
    items: items.map(ownerItemView),
  };
}

export function agentState(artifact: Artifact, waiting: boolean): AgentState {
  if (hasUnfinishedReceipts(artifact)) return 'working';
  if (hasPendingItems(artifact)) return 'sent';
  return waiting ? 'connected' : 'idle';
}

export function agentView(
  artifact: Artifact,
  waiting: boolean,
  at: number,
): AgentView {
  const items = retainedItems(artifact, at).toArray();
  return {
    ...detailsOf(artifact),
    pending: artifact.drafts.map(
      ({ id, content: { tool, summary, context } }) => ({
        id,
        tool,
        summary,
        context,
      }),
    ),
    sent: summarizeSubmissions(artifact, items),
    progress: progressOf(items),
    agent: agentState(artifact, waiting),
    ...(artifact.attempt ? { attempt: artifact.attempt.id } : {}),
  };
}

function submissionContexts(
  artifact: Artifact,
  items: readonly StoredItem[],
): SubmissionContext[] {
  const groups = Map.groupBy(items, ({ submission }) => submission);
  const instructions = new Map<string, string>();
  for (const item of artifact.items)
    if (
      item.kind === 'instruction' &&
      item.state.kind !== 'withdrawn' &&
      groups.has(item.submission)
    )
      instructions.set(item.submission, item.content.text);
  return artifact.submissions.flatMap(
    ({ id, revision, source, page, instruction }) => {
      const group = groups.get(id);
      if (!group) return [];
      const context = { id, revision, source, page };
      const text = instruction ?? instructions.get(id);
      return [
        text !== undefined && !group.some(({ kind }) => kind === 'instruction')
          ? { ...context, instruction: text }
          : context,
      ];
    },
  );
}

export function deliveryView(
  artifact: Artifact,
  receipt: number,
  attempt: string,
): FeedbackDelivery {
  const items = processingItems(artifact, { receipt, attempt }).toArray();
  return {
    status: 'feedback',
    source: sourceOf(artifact),
    attempt,
    receipt: receiptId(artifact.id, attempt, receipt),
    items: items.map(agentItemView),
    submissions: submissionContexts(artifact, items),
  };
}

export function queryView(
  artifact: Artifact,
  {
    submission,
    tool,
    state,
    limit: requested,
    cursor: start,
  }: Omit<AgentInput<'query'>, 'artifact'>,
  at: number,
): QueryResult {
  const limit = Math.max(1, Math.min(100, Number(requested ?? 25)));
  const cursor = Number(start ?? 0);
  const page = retainedItems(artifact, at)
    .filter(
      (item) =>
        (!submission || item.submission === submission) &&
        (!tool || (item.kind === 'review' && item.content.tool === tool)) &&
        (!state || item.state.kind === state),
    )
    .drop(cursor)
    .take(limit + 1)
    .toArray();
  const items = page.slice(0, limit);
  return {
    items: items.map(agentItemView),
    submissions: submissionContexts(artifact, items),
    ...(page.length > limit ? { next: String(cursor + limit) } : {}),
  };
}
