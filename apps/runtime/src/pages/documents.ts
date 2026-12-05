import { createHash } from 'node:crypto';

import type { JoinBootstrap, OwnerBootstrap } from '@humagent/contracts/owner';
import { BOOTSTRAP_ID, JSON_MIME } from '@humagent/contracts/wire';

import type { DocumentAssets } from '#runtime/assets';
import { version } from '#runtime/version';

const MIB = 1024 * 1024;
export const FETCH_DESTINATION_HEADER = 'sec-fetch-dest';
export const DOCUMENT_LIMIT = 8 * MIB;
export const documentLimitMessage = (subject: string) =>
  `${subject} exceeds ${DOCUMENT_LIMIT / MIB} MiB`;
export const digest = (value: Uint8Array) =>
  createHash('sha256').update(value).digest('hex');

export const isDocumentRequest = (destination: string | string[] | undefined) =>
  destination === undefined ||
  destination === 'document' ||
  destination === 'iframe';

function bootstrapScript(bootstrap: JoinBootstrap | OwnerBootstrap) {
  const data = JSON.stringify(bootstrap).replaceAll('<', '\\u003c');
  return `<script type="${JSON_MIME}" id="${BOOTSTRAP_ID}">${data}</script>`;
}

export function joinDocument(sourcePath: string, script: string) {
  return `<!doctype html><meta charset="utf-8"><title>Open Humagent</title>${bootstrapScript({ sourcePath })}<script type="module" src="${script}"></script>`;
}

export function inject(
  html: string,
  bootstrap: Omit<OwnerBootstrap, 'serverVersion'>,
  assets: DocumentAssets,
) {
  // Insert after the initial doctype, before any source scripts run.
  const prefix = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? '';
  const links = assets.styles
    .map((href) => `<link rel="stylesheet" href="${href}">`)
    .join('');
  const owner: OwnerBootstrap = { ...bootstrap, serverVersion: version };
  return `${prefix}<script src="${assets.capture}"></script>${bootstrapScript(owner)}${links}<script type="module" src="${assets.script}"></script>${html.slice(prefix.length)}`;
}

export function sourcePolicy(origin: string, network: boolean) {
  const net = network ? ' http: https: ws: wss:' : '';
  const inline = network ? " 'unsafe-inline'" : '';
  const socket = origin.replace(/^http:/, 'ws:');
  return `default-src 'none'; script-src 'self'${inline}${net}; style-src 'self' 'unsafe-inline'${net}; img-src 'self' data: blob:${net}; font-src 'self' data:${net}; connect-src 'self' ${socket}${net}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`;
}

export const JOIN_POLICY =
  "default-src 'none'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
