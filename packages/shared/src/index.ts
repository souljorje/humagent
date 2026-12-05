export * from './attempt';
export * from './changes';
export * from './errors';
export * from './is';
export * from './json';
export * from './labels';
export * from './limits';
export * from './records';
export * from './tools';

export function isIdentifier(value: string) {
  return /^[\w-]{1,200}$/.test(value);
}
