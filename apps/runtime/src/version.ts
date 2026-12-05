import { readFileSync } from 'node:fs';

/** Read package metadata from the package that contains the built CLI. */
const metadata: { version: string; engines: Record<'node' | 'bun', string> } =
  JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  );
export const { version } = metadata;
export const minimumRuntime = {
  node: metadata.engines.node.slice(2),
  bun: metadata.engines.bun.slice(2),
} as const;
export const runtimeName = process.versions.bun ? 'bun' : 'node';
export const runtimeVersion = process.versions.bun ?? process.versions.node;

function hasMinimumVersion(actual: string, minimum: string) {
  const [actualCore, prerelease] = actual.split('+', 1)[0]!.split('-', 2);
  const actualParts = actualCore!.split('.').map(Number);
  const minimumParts = minimum.split('.').map(Number);
  for (
    let index = 0;
    index < Math.max(actualParts.length, minimumParts.length);
    index++
  ) {
    const difference = (actualParts[index] ?? 0) - (minimumParts[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return prerelease === undefined;
}

export const runtimeSupported = hasMinimumVersion(
  runtimeVersion,
  minimumRuntime[runtimeName],
);
