import type { Hono } from 'hono';

import { isOperation, type Operation, operations, RPC_ROUTE } from '@/protocol';
import type { Env } from '@/server/listener';
import type { Runtime } from '@/server/runtime';
import { ensure } from '@/shared/validate';

import { type Access, authorize } from './access';
import { handlers } from './handlers';
import { JSON_HEADERS, jsonBody, notFound } from './http';
import { waitResponse } from './wait';

function parseInput<S extends Operation['input']>(schema: S, body: unknown) {
  const input = schema.safeParse(body);
  ensure(input.success, 'Invalid operation input');
  return input.data;
}

export function registerRpc(
  app: Hono<Env>,
  runtime: Runtime,
  access: Access,
  origin: () => string,
) {
  app.post(RPC_ROUTE, async ({ req }) => {
    authorize(req.raw, origin(), access);
    const name = req.param('operation');
    if (!isOperation(name)) notFound();
    const operation: Operation = operations[name];
    ensure(
      operation.roles.includes(access.role),
      'Operation is forbidden on this origin',
      'FORBIDDEN',
      403,
    );
    const body = await jsonBody(req.raw);
    if (name === 'wait')
      return waitResponse(
        parseInput(operations.wait.input, body),
        runtime,
        req.raw,
      );
    // The handlers and schemas have the same key. This is the dynamic dispatch boundary.
    const run = handlers[name] as (
      input: unknown,
      runtime: Runtime,
      access: Access,
    ) => unknown;
    return Response.json(
      run(parseInput(operation.input, body), runtime, access),
      {
        headers: JSON_HEADERS,
      },
    );
  });
}
