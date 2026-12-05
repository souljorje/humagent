import type { Source } from '@humagent/contracts/primitives';

export type SourceIdentity = Pick<Source, 'kind' | 'value'>;

export function sourceIdentity({
  kind,
  value,
}: SourceIdentity): SourceIdentity {
  return { kind, value };
}

export function isSameSource(a: SourceIdentity, b: SourceIdentity) {
  return a.kind === b.kind && a.value === b.value;
}
