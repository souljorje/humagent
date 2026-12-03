import {
  isOperation,
  type Operation,
  operations,
} from '@humagent/contracts/operations';
import {
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  RPC_ROUTE,
} from '@humagent/contracts/wire';
import { type Actor, authorize } from '@humagent/core/access';
import type { ApplicationPorts } from '@humagent/core/ports';
import type { Env, Hono } from 'hono';

import { handlers } from './handlers';
import { JSON_HEADERS, jsonBody, notFound } from './http';
import { ensure } from './validation';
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
    ensure(
      req.header(PROTOCOL_HEADER) === PROTOCOL_VERSION,
      'Humagent protocol changed. Restart the runtime and reload the page.',
      'PROTOCOL_MISMATCH',
      409,
    );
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
    return Response.json(
      await run(ports, actor, parseInput(operation.input, body)),
      {
        headers: JSON_HEADERS,
      },
    );
  });
}
