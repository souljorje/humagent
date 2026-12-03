/** Bind all RPC operations to a server address and credential. */
import {
  type Input,
  type Name,
  operations,
  type Output,
} from '@humagent/contracts/operations';
import {
  OWNER_KEY_HEADER,
  WAIT_CONTENT_TYPE,
  type WaitEvent,
} from '@humagent/contracts/wire';

import { readWait } from './client-http';
import { type CallOptions, post, unary } from './request';

type UnaryClient = {
  [K in Exclude<Name, 'wait'>]: (
    input: Input<K>,
    options?: CallOptions,
  ) => Promise<Output<K>>;
};

export type Client = UnaryClient & {
  wait(input: Input<'wait'>, options?: CallOptions): AsyncIterable<WaitEvent>;
};

interface ClientOptions {
  readonly origin: string;
  readonly auth:
    | { readonly role: 'agent'; readonly token: string }
    | { readonly role: 'owner'; readonly key: string };
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

export function createClient({ auth, ...options }: ClientOptions): Client {
  const authorization: Record<string, string> =
    auth.role === 'agent'
      ? { authorization: `Bearer ${auth.token}` }
      : { [OWNER_KEY_HEADER]: auth.key };
  const config = { ...options, authorization };
  const wait: Client['wait'] = async function* (input, options) {
    yield* readWait(
      await post(config, 'wait', input, options, WAIT_CONTENT_TYPE),
      input.openOnly === true,
    );
  };
  return Object.fromEntries(
    (Object.keys(operations) as Name[]).map((name) => [
      name,
      name === 'wait' ? wait : unary(config, name),
    ]),
  ) as Client;
}
