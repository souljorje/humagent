import type { Input, Name, Output } from '@humagent/contracts/operations';
import { RPC_PATH } from '@humagent/contracts/wire';

import { replyError } from './reply';

export interface CallOptions {
  readonly signal?: AbortSignal;
}

interface RequestOptions {
  readonly origin: string;
  readonly authorization: Readonly<Record<string, string>>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

export async function post(
  { origin, authorization, fetch: fetcher = globalThis.fetch }: RequestOptions,
  name: Name,
  input: unknown,
  options?: CallOptions,
  accept = 'application/json',
) {
  const headers = new Headers({
    'content-type': 'application/json',
    accept,
    ...authorization,
  });
  const response = await fetcher(new URL(`${RPC_PATH}/${name}`, origin).href, {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
    credentials: 'omit',
    redirect: 'error',
    signal: options?.signal,
  });
  if (!response.ok) throw await replyError(response);
  return response;
}

export function unary<K extends Exclude<Name, 'wait'>>(
  config: RequestOptions,
  name: K,
): (input: Input<K>, options?: CallOptions) => Promise<Output<K>> {
  return (input, options) =>
    post(config, name, input, options).then(
      (response) => response.json() as Promise<Output<K>>,
    );
}
