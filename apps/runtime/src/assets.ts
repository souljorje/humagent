/** Client assets stay in memory for the lifetime of the server. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BROWSER_ENTRY, RESERVED_PATH } from '@humagent/contracts/wire';
import { ensure } from '@humagent/core/errors';

import { CSS_MIME, SCRIPT_MIME } from './http/response';
import { version } from './version';

export const ASSET_PREFIX = `${RESERVED_PATH}/assets/`;
const CLIENT = fileURLToPath(new URL('../client/', import.meta.url));
export const EXAMPLES = fileURLToPath(new URL('../examples/', import.meta.url));
export const MANIFEST = path.join(CLIENT, '.vite/manifest.json');
export const demoSource = (directory: string) =>
  path.join(directory, 'demos', version, 'index.html');

interface Entry {
  file: string;
  name?: string;
  isEntry?: boolean;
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
function requireBrowserEntry(manifest: Manifest, name: string) {
  const match = Object.entries(manifest).find(
    ([, entry]) => entry.isEntry && entry.name === name,
  );
  ensure(match, `Missing browser entry: ${name}`);
  const [key, { file }] = match;
  return { key, script: assetUrl(file) };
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
      type: file.endsWith('.css') ? CSS_MIME : SCRIPT_MIME,
    });
  }
  const main = requireBrowserEntry(manifest, BROWSER_ENTRY.main);
  return {
    assets,
    page: {
      capture: requireBrowserEntry(manifest, BROWSER_ENTRY.capture).script,
      script: main.script,
      styles: [...new Set(sheetsOf(manifest, main.key, new Set()))].map(
        assetUrl,
      ),
    },
    join: requireBrowserEntry(manifest, BROWSER_ENTRY.join).script,
  };
}

export type Assets = ReturnType<typeof loadAssets>;
