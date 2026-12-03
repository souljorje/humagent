import { readFileSync } from 'node:fs';

/** Read package metadata from the package that contains the built CLI. */
export const version: string = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
).version;
export const runtimeName = process.versions.bun ? 'bun' : 'node';
export const runtimeVersion = process.versions.bun ?? process.versions.node;
