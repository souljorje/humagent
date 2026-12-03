import type { Env, Hono } from 'hono';

import { type Actor, authorize } from '@/application/access';
import type { ApplicationPorts } from '@/application/ports';
import { RPC_ROUTE } from '@/protocol/contracts';
import { isOperation, type Operation, operations } from '@/protocol/operations';
import { ensure } from '@/shared/validate';

import { handlers } from './handlers';
import { JSON_HEADERS, jsonBody, notFound } from './http';
import { waitResponse } from './wait';

function parseInput<S extends Operation['input']>(schema: S, body: unknown) {
  const input = schema.safeParse(body);
  ensure(input.success, 'Invalid operation input');
  return input.data;
}

export function registerRpc<E extends Env>(
  app: Hono<E>,
  ports: ApplicationPorts,
  authenticate: (request: Request) => Actor,
) {
  app.post(RPC_ROUTE, async ({ req }) => {
    const actor = authenticate(req.raw);
    const name = req.param('operation');
    if (!isOperation(name)) notFound();
    const operation: Operation = operations[name];
    authorize(name, actor);
    const body = await jsonBody(req.raw);
    if (name === 'wait')
      return waitResponse(
        parseInput(operations.wait.input, body),
        ports,
        actor,
        req.raw,
      );
    // The handlers and schemas have the same key. This is the dynamic dispatch boundary.
    const run = handlers[name] as (
      ports: ApplicationPorts,
      actor: Actor,
      input: unknown,
    ) => unknown;
    return Response.json(run(ports, actor, parseInput(operation.input, body)), {
      headers: JSON_HEADERS,
    });
  });
}
