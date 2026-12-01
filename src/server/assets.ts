/** Client assets stay in memory for the lifetime of the server. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RESERVED_PATH } from '@/protocol';
import { ensure } from '@/shared/validate';

import { version } from './version';

export const noStore = (type: string, extra: Record<string, string> = {}) => ({
  'content-type': type,
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  ...extra,
});

export const ASSET_PREFIX = `${RESERVED_PATH}/assets/`;
const CLIENT = fileURLToPath(new URL('../client/', import.meta.url));
export const EXAMPLES = fileURLToPath(new URL('../examples/', import.meta.url));
export const MANIFEST = path.join(CLIENT, '.vite/manifest.json');
export const demoSource = (directory: string) =>
  path.join(directory, 'demos', version, 'index.html');

interface Entry {
  file: string;
  css?: string[];
  imports?: string[];
  dynamicImports?: string[];
}
type Manifest = Record<string, Entry>;
export interface DocumentAssets {
  capture: string;
  script: string;
  styles: readonly string[];
}
interface Asset {
  bytes: Uint8Array<ArrayBuffer>;
  type: string;
}

function sheetsOf(
  manifest: Manifest,
  name: string,
  visited: Set<string>,
): string[] {
  if (visited.has(name)) return [];
  visited.add(name);
  const { css = [], imports = [] } = manifest[name]!;
  return [
    ...imports.flatMap((item) => sheetsOf(manifest, item, visited)),
    ...css,
  ];
}

const assetUrl = (file: string) => `${RESERVED_PATH}/${file}`;
function entryScript(manifest: Manifest, name: string) {
  const entry = manifest[name];
  ensure(entry, `Missing browser entry: ${name}`);
  return assetUrl(entry.file);
}

export function loadAssets() {
  const manifest: Manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const files = Object.values(manifest).flatMap(({ file, css = [] }) => [
    file,
    ...css,
  ]);
  const assets = new Map<string, Asset>();
  for (const file of new Set(files)) {
    ensure(
      /^assets\/[\w-]+\.(?:js|css)$/.test(file),
      'Invalid browser asset name',
    );
    assets.set(assetUrl(file), {
      bytes: readFileSync(path.join(CLIENT, file)),
      type: file.endsWith('.css') ? 'text/css' : 'text/javascript',
    });
  }
  return {
    assets,
    page: {
      capture: entryScript(manifest, 'client/page/capture.ts'),
      script: entryScript(manifest, 'client/main.ts'),
      styles: [...new Set(sheetsOf(manifest, 'client/main.ts', new Set()))].map(
        assetUrl,
      ),
    },
    join: entryScript(manifest, 'client/join.ts'),
  };
}

export type Assets = ReturnType<typeof loadAssets>;
