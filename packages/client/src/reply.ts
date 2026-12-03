import { errorBody } from '@humagent/contracts/schemas';

export class RpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(`${code}: ${message}`);
    this.name = 'RpcError';
  }
}

export async function replyError(response: Response): Promise<RpcError> {
  let value: unknown;
  try {
    value = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const parsed = errorBody.safeParse(value);
  return parsed.success
    ? new RpcError(parsed.data.error, parsed.data.message, response.status)
    : new RpcError('HTTP_ERROR', `HTTP ${response.status}`, response.status);
}
