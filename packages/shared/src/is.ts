import type { ObjectValue } from './json';

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function isNumber(value: unknown): value is number {
  return Number.isFinite(value);
}

export function isDefined<T>(value: T | undefined): value is T {
  return typeof value !== 'undefined';
}

export function isNullish(value: unknown): value is null | undefined {
  return value == null;
}

export function isFunction<T extends (...args: never[]) => unknown>(
  value: unknown,
): value is T {
  return typeof value === 'function';
}

export function isPlainObject(value: unknown): value is ObjectValue {
  if (Object.prototype.toString.call(value) !== '[object Object]') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}
