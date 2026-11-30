/** Bind all RPC operations to a server address and credential. */
import { OWNER_KEY_HEADER, RPC_PATH } from './contracts';
import { readWait, replyError, WAIT_CONTENT_TYPE } from './http';
import {
  operations,
  type Input,
  type Name,
  type Operation,
  type Output,
  type Streamed,
} from './operations';

interface CallOptions {
  readonly signal?: AbortSignal;
}

export type Client = {
  [K in Name]: (
    input: Input<K>,
    options?: CallOptions,
  ) => Streamed<K> extends true ? AsyncIterable<Output<K>> : Promise<Output<K>>;
};

interface ClientOptions {
  readonly origin: string;
  readonly auth:
    | { readonly role: 'agent'; readonly token: string }
    | { readonly role: 'owner'; readonly key: string };
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

async function* stream(
  request: () => Promise<Response>,
  { openOnly }: Input<'wait'>,
) {
  yield* readWait(await request(), openOnly === true);
}

async function post(
  { origin, auth, fetch: fetcher = globalThis.fetch }: ClientOptions,
  name: string,
  operation: Operation,
  input: unknown,
  options?: CallOptions,
) {
  const headers = new Headers({
    'content-type': 'application/json',
    accept: operation.stream ? WAIT_CONTENT_TYPE : 'application/json',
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
  // Each key comes from the operation list. The stream flag selects its return shape.
  return Object.fromEntries(
    Object.entries<Operation>(operations).map(([name, operation]) => [
      name,
      (input: unknown, options?: CallOptions) => {
        const request = () => post(config, name, operation, input, options);
        return operation.stream
          ? stream(request, input as Input<'wait'>)
          : request().then((response) => response.json());
      },
    ]),
  ) as unknown as Client;
}
