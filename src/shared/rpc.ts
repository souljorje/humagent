import type { failure } from '@/server/control/http';

type ErrorBody = ReturnType<typeof failure>;

/** Global error handlers can answer any RPC route. */
export type RpcReply<T> =
  | { readonly ok: true; json(): Promise<T> }
  | { readonly ok: false; json(): Promise<ErrorBody> };

export const rpcError = ({ error, message }: ErrorBody) =>
  new Error(`${error}: ${message}`);

export async function readReply<T>(pending: Promise<RpcReply<T>>) {
  const response = await pending;
  if (!response.ok) throw rpcError(await response.json());
  return response.json();
}
