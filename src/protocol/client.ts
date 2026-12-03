import { readWait, replyError } from './client-http';
/** Bind all RPC operations to a server address and credential. */
import { OWNER_KEY_HEADER, RPC_PATH, type WaitEvent } from './contracts';
import { WAIT_CONTENT_TYPE } from './http';
import { type Input, type Name, operations, type Output } from './operations';

interface CallOptions {
  readonly signal?: AbortSignal;
}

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

async function post(
  { origin, auth, fetch: fetcher = globalThis.fetch }: ClientOptions,
  name: string,
  input: unknown,
  options?: CallOptions,
) {
  const headers = new Headers({
    'content-type': 'application/json',
    accept: name === 'wait' ? WAIT_CONTENT_TYPE : 'application/json',
  });
  if (auth.role === 'agent')
    headers.set('authorization', `Bearer ${auth.token}`);
  else headers.set(OWNER_KEY_HEADER, auth.key);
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

export function createClient(config: ClientOptions): Client {
  const wait: Client['wait'] = async function* (input, options) {
    yield* readWait(
      await post(config, 'wait', input, options),
      input.openOnly === true,
    );
  };
  return Object.fromEntries(
    Object.keys(operations).map((name) => [
      name,
      name === 'wait'
        ? wait
        : (input: unknown, options?: CallOptions) =>
            post(config, name, input, options).then((response) =>
              response.json(),
            ),
    ]),
  ) as Client;
}
