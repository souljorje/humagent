import {
  cloneJson,
  isReservedJsonKey,
  type Json,
  type ObjectValue,
} from '@/shared/json';
import { isMarkerPosition, type MarkerPosition } from '@/shared/marker';
import { createSession } from './model';
import { orderChanges } from './reviews';
import type {
  Feedback,
  Receipt,
  ReviewInput,
  SavedReview,
  Session,
  Source,
  Target,
} from './types';
import { ensure, isAnchorOffset, object } from './validate';

interface LegacyReview {
  readonly id: string;
  readonly kind: string;
  readonly comment?: string;
  readonly data?: Json;
  readonly target?: ObjectValue;
}

interface LegacyDraft {
  readonly review: LegacyReview;
  readonly revision: string;
  readonly key?: string;
  readonly marker?: MarkerPosition;
  readonly local?: Json;
}

interface LegacyFeedback {
  readonly id: string;
  readonly revision: string;
  readonly instruction?: string;
  readonly reviews: readonly LegacyReview[];
  readonly status: 'queued' | 'delivered' | 'completed';
  readonly deliveries: number;
}

interface LegacySession {
  readonly id: string;
  readonly title: string;
  readonly source: Source;
  readonly sessionKey: string;
  readonly revision: string;
  readonly pagePath?: string;
  readonly createdAt: string;
  readonly ended: boolean;
  readonly pending: readonly LegacyDraft[];
  readonly instruction: string;
  readonly feedback: readonly LegacyFeedback[];
  readonly delivery?: {
    readonly receipt: string;
    readonly feedbackIds: readonly string[];
  };
  readonly completed: readonly string[];
}

function strings(values: unknown): values is readonly string[] {
  return (
    Array.isArray(values) && values.every((value) => typeof value === 'string')
  );
}

function fileSession(value: unknown): LegacySession {
  object(value, 'Stored session');
  const {
    id,
    title,
    revision,
    sessionKey,
    source,
    pagePath,
    createdAt,
    ended,
    pending,
    instruction,
    feedback,
    completed,
  } = value;
  object(source, 'Stored source');
  ensure(
    typeof id === 'string' &&
      typeof title === 'string' &&
      typeof revision === 'string' &&
      typeof sessionKey === 'string' &&
      (source.kind === 'file' || source.kind === 'url') &&
      typeof source.value === 'string' &&
      typeof source.network === 'boolean' &&
      (source.root === undefined || typeof source.root === 'string') &&
      (pagePath === undefined || typeof pagePath === 'string') &&
      typeof createdAt === 'string' &&
      typeof ended === 'boolean' &&
      Array.isArray(pending) &&
      typeof instruction === 'string' &&
      Array.isArray(feedback) &&
      strings(completed),
    'Unsupported or corrupt session',
  );
  return value as unknown as LegacySession;
}

function legacyEditData(data: Json | undefined) {
  if (data === undefined) return undefined;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const { before, after } = data as ObjectValue;
  return {
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
  };
}

function legacyPage(revision: string, legacy: LegacySession): string {
  const { pagePath, source } = legacy;
  if (
    revision !== legacy.revision ||
    !pagePath?.startsWith('/') ||
    pagePath.startsWith('//')
  )
    return source.value;

  if (source.kind === 'url') {
    const origin = source.value.match(/^https?:\/\/[^/?#]+/)?.[0];
    return origin ? origin + pagePath : source.value;
  }

  const { root } = source;
  if (root === undefined) return source.value;
  // File routes record a path relative to the source root.
  const separator = /^(?:[a-z]:[\\/]|\\\\)/i.test(root) ? '\\' : '/';
  try {
    const path = decodeURIComponent(pagePath.split('?')[0]!)
      .split('/')
      .filter(Boolean)
      .join(separator);
    if (path) return root + (root.endsWith(separator) ? '' : separator) + path;
  } catch {
    return source.value;
  }
  return source.value;
}

function locatorObject(value: unknown): value is ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function locatorFields(fields: ObjectValue) {
  const entries = Object.entries(fields).flatMap(([key, value]) => {
    if (isReservedJsonKey(key)) return [];
    try {
      return [[key, cloneJson(value)] as const];
    } catch {
      return [];
    }
  });
  return Object.fromEntries(entries);
}

function normalizePoint(point: Json | undefined) {
  if (!locatorObject(point) || !isMarkerPosition(point)) return undefined;
  const { x, y, ...fields } = point;
  return { ...locatorFields(fields), x, y };
}

function normalizeAnchor(anchor: Json | undefined) {
  if (!locatorObject(anchor)) return undefined;
  const { start, end, quote, prefix, suffix, ...fields } = anchor;
  const normalized = {
    ...locatorFields(fields),
    ...(isAnchorOffset(start) ? { start } : {}),
    ...(isAnchorOffset(end) ? { end } : {}),
    ...(typeof quote === 'string' ? { quote } : {}),
    ...(typeof prefix === 'string' ? { prefix } : {}),
    ...(typeof suffix === 'string' ? { suffix } : {}),
  };
  return Object.keys(normalized).length ? normalized : undefined;
}

function normalizeCoordinates(coordinates: Json | undefined) {
  if (!locatorObject(coordinates)) return undefined;
  const { space, x: _, y: __, ...fields } = coordinates;
  if (!isMarkerPosition(coordinates)) return undefined;
  const { x, y } = coordinates;
  return {
    ...locatorFields(fields),
    x,
    y,
    ...(typeof space === 'string' ? { space } : {}),
  };
}

function normalizeTarget(target: Json | undefined): Target | undefined {
  if (!locatorObject(target)) return undefined;
  const {
    id,
    selector,
    text,
    url,
    anchor,
    point,
    coordinates,
    found,
    ...fields
  } = target;
  const normalizedAnchor = normalizeAnchor(anchor);
  const normalizedPoint = normalizePoint(point);
  const normalizedCoordinates = normalizeCoordinates(coordinates);
  const locator = {
    ...locatorFields(fields),
    ...(typeof id === 'string' ? { id } : {}),
    ...(typeof selector === 'string' ? { selector } : {}),
    ...(typeof text === 'string' ? { text } : {}),
    ...(typeof url === 'string' ? { url } : {}),
    ...(normalizedAnchor ? { anchor: normalizedAnchor } : {}),
    ...(normalizedPoint ? { point: normalizedPoint } : {}),
    ...(normalizedCoordinates ? { coordinates: normalizedCoordinates } : {}),
    ...(found === false ? { found: false as const } : {}),
  };
  return Object.keys(locator).length ? locator : undefined;
}

/** Convert old review data with the meaning saved on disk. */
function reviewInput(
  review: LegacyReview,
  revision: string,
  legacy: LegacySession,
): ReviewInput {
  object(review, 'Stored review');
  ensure(
    typeof review.id === 'string' && typeof review.kind === 'string',
    'Invalid stored review',
  );
  const { kind, comment, data: legacyData } = review;
  const target = normalizeTarget(review.target);
  const editData = kind === 'edit' ? legacyEditData(legacyData) : undefined;
  const { before, after } = editData ?? {};
  const edit =
    target && typeof before === 'string' && typeof after === 'string'
      ? { value: after, oldValue: before }
      : undefined;
  const data = kind === 'edit' ? editData : legacyData;
  const title = edit ? 'Text edit' : kind === 'comment' ? 'Comment' : kind;
  const targets = target ? [target] : [];
  return {
    tool: kind === 'edit' ? 'text-edit' : kind,
    targets,
    changes: edit ? [{ id: 'text', type: 'text', target: 0, ...edit }] : [],
    summary: {
      title,
      items: edit ? [{ label: 'Text', ...edit }] : [],
      ...(typeof comment === 'string' ? { comment } : {}),
    },
    context: {
      page:
        typeof target?.url === 'string'
          ? target.url
          : legacyPage(revision, legacy),
      revision,
    },
    ...(data === undefined || edit ? {} : { data }),
  };
}

function localFields(
  draft: LegacyDraft,
  format: 4 | 5,
): Pick<SavedReview, 'marker' | 'local' | 'key'> {
  let { marker, local } = draft;
  if (
    format === 4 &&
    draft.review.target &&
    local &&
    typeof local === 'object' &&
    !Array.isArray(local) &&
    'marker' in local &&
    isMarkerPosition(local.marker)
  ) {
    const { marker: position, ...remaining } = local;
    marker = { x: position.x, y: position.y };
    local = Object.keys(remaining).length ? (remaining as Json) : undefined;
  }
  return {
    ...(draft.key === undefined ? {} : { key: draft.key }),
    ...(marker === undefined ? {} : { marker: { x: marker.x, y: marker.y } }),
    ...(local === undefined ? {} : { local }),
  };
}

function receiptFor(
  legacy: LegacySession,
  feedback: readonly Feedback[],
): Receipt | undefined {
  if (legacy.delivery === undefined) return undefined;
  object(legacy.delivery, 'Stored delivery');
  const { receipt, feedbackIds } = legacy.delivery;
  const ids = new Set(feedback.map(({ id }) => id));
  ensure(
    typeof receipt === 'string' &&
      !legacy.completed.includes(receipt) &&
      strings(feedbackIds) &&
      feedbackIds.length > 0 &&
      new Set(feedbackIds).size === feedbackIds.length &&
      feedbackIds.every((id) => ids.has(id)),
    'Invalid stored receipt',
  );
  return { id: receipt, feedbackIds };
}

/** Migrate parsed files. Storage can supply the last-write time from file metadata. */
export function migrateSession(file: unknown, lastWriteAt?: number): Session {
  object(file, 'Session file');
  const { format } = file;
  ensure(format === 4 || format === 5, 'Unsupported session format');
  const legacy = fileSession(file.session);
  ensure(legacy.createdAt.endsWith('Z'), 'Invalid stored creation time');
  const createdAt = Date.parse(legacy.createdAt);
  const at = lastWriteAt ?? createdAt;
  ensure(
    Number.isSafeInteger(createdAt) && Number.isSafeInteger(at),
    'Invalid stored time',
  );

  const {
    id,
    title,
    source,
    sessionKey,
    pagePath,
    instruction,
    ended,
    completed,
  } = legacy;
  const session = createSession({
    id,
    title,
    source,
    sessionKey,
    createdAt,
    ...(pagePath === undefined ? {} : { pagePath }),
  });
  const reviews = new Map<string, SavedReview>();
  const feedback = new Map<string, Feedback>();
  let changeOrder = 0;

  for (const batch of legacy.feedback) {
    object(batch, 'Stored feedback');
    if (batch.status === 'completed') continue;
    ensure(
      (batch.status === 'queued' || batch.status === 'delivered') &&
        typeof batch.id === 'string' &&
        !feedback.has(batch.id) &&
        typeof batch.revision === 'string' &&
        (batch.instruction === undefined ||
          typeof batch.instruction === 'string') &&
        Number.isSafeInteger(batch.deliveries) &&
        batch.deliveries >= 0 &&
        Array.isArray(batch.reviews),
      'Invalid stored feedback',
    );
    const reviewIds: string[] = [];
    for (const review of batch.reviews) {
      const input = reviewInput(review, batch.revision, legacy);
      ensure(!reviews.has(review.id), 'Duplicate stored review ID');
      const ordered = orderChanges(input.changes, [], changeOrder);
      changeOrder = ordered.changeOrder;
      reviews.set(review.id, {
        ...input,
        id: review.id,
        draftVersion: 1,
        changes: ordered.changes,
      });
      reviewIds.push(review.id);
    }
    const { id, revision, instruction, deliveries } = batch;
    feedback.set(id, {
      id,
      revision,
      deliveries,
      reviewIds,
      ...(instruction === undefined ? {} : { instruction }),
    });
  }
  for (const draft of legacy.pending) {
    object(draft, 'Stored draft');
    ensure(
      typeof draft.revision === 'string' &&
        (draft.key === undefined || typeof draft.key === 'string') &&
        (draft.marker === undefined || isMarkerPosition(draft.marker)),
      'Invalid stored draft',
    );
    const input = reviewInput(draft.review, draft.revision, legacy);
    const { id } = draft.review;
    ensure(!reviews.has(id), 'Duplicate stored review ID');
    const ordered = orderChanges(input.changes, [], changeOrder);
    changeOrder = ordered.changeOrder;
    reviews.set(id, {
      ...input,
      ...localFields(draft, format),
      id,
      draftVersion: 1,
      changes: ordered.changes,
    });
  }

  const unfinished = [...feedback.values()];
  const receipt = receiptFor(legacy, unfinished);
  return {
    ...session,
    ended,
    instruction,
    lastWriteAt: at,
    reviews: [...reviews.values()],
    feedback: unfinished,
    completedReceipts: completed,
    changeOrder,
    ...(receipt === undefined ? {} : { receipt }),
  };
}
