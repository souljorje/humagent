export type Json =
  null | boolean | number | string | readonly Json[] | ObjectValue;
export type ObjectValue = { readonly [key: string]: Json };

export function isObjectValue(value: unknown): value is ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export const isReservedJsonKey = (key: string) =>
  key === '__proto__' || key === 'constructor' || key === 'prototype';

type JsonPath = readonly (string | number)[];

interface Walk {
  readonly path: (string | number)[];
  readonly ancestors: Set<object>;
  readonly depthRoot?: (path: JsonPath) => boolean;
  readonly clone: boolean;
}

function visitProperty(
  source: object,
  key: string | number,
  walk: Walk,
  depth: number,
): Json {
  const property = Object.getOwnPropertyDescriptor(source, key);
  if (!property?.enumerable || !Object.hasOwn(property, 'value'))
    throw new Error('JSON properties must be enumerable data values');
  walk.path.push(key);
  const value = visit(property.value, walk, depth);
  walk.path.pop();
  return value;
}

function visitArray(
  source: readonly unknown[],
  walk: Walk,
  depth: number,
): Json {
  if (Reflect.ownKeys(source).length !== source.length + 1)
    throw new Error('JSON arrays cannot have holes or extra properties');
  const result: Json[] | undefined = walk.clone ? [] : undefined;
  for (let index = 0; index < source.length; index++) {
    const item = visitProperty(source, index, walk, depth);
    result?.push(item);
  }
  return result ?? (source as readonly Json[]);
}

function visitObject(source: object, walk: Walk, depth: number): Json {
  const prototype = Object.getPrototypeOf(source);
  if (prototype !== null && prototype !== Object.prototype)
    throw new Error('JSON objects must be plain objects');
  const result: Record<string, Json> | undefined = walk.clone ? {} : undefined;
  for (const key of Reflect.ownKeys(source)) {
    if (typeof key !== 'string' || isReservedJsonKey(key))
      throw new Error('Unsupported JSON property');
    const value = visitProperty(source, key, walk, depth);
    if (result) result[key] = value;
  }
  return result ?? (source as ObjectValue);
}

const MAX_DEPTH = 24;

function visit(value: unknown, walk: Walk, depth: number): Json {
  if (walk.depthRoot?.(walk.path)) depth = 0;
  if (depth >= MAX_DEPTH) throw new Error('JSON is nested too deeply');
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('JSON numbers must be finite');
    return value;
  }
  if (typeof value !== 'object')
    throw new Error('Only JSON values are supported');
  if (walk.ancestors.has(value))
    throw new Error('JSON values cannot contain cycles');
  walk.ancestors.add(value);
  const result = Array.isArray(value)
    ? visitArray(value, walk, depth + 1)
    : visitObject(value, walk, depth + 1);
  walk.ancestors.delete(value);
  return result;
}

/** Copy plain JSON. Shared references are valid unless they lead back to an ancestor. */
export function cloneJson<T>(value: T): T {
  return visit(value, { path: [], ancestors: new Set(), clone: true }, 0) as T;
}

export function ensureValidJson(
  value: unknown,
  depthRoot?: (path: JsonPath) => boolean,
) {
  const path: (string | number)[] = [];
  try {
    visit(value, { path, ancestors: new Set(), clone: false, depthRoot }, 0);
  } catch (error) {
    if (depthRoot && error instanceof Error && path.length)
      throw new Error(`${path.join('.')}: ${error.message}`, { cause: error });
    throw error;
  }
}
