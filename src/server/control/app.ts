/** The control routes of a running server. */
import { Hono } from 'hono';
import type { ApplyGlobalResponse } from 'hono/client';
import type {
  ClientErrorStatusCode,
  ServerErrorStatusCode,
} from 'hono/utils/http-status';

import { openSession, type Runtime } from '@/server/runtime';
import { ensure } from '@/shared/validate';

import { checkOrigin, controlOnly, notFound, unknownOperation } from './access';
import { fail, type failure, json, JSON_HEADERS, jsonBody } from './http';
import { publicRoutes } from './public-routes';
import { sessionRoutes } from './session-routes';

/** The reply to a stop leaves before the server closes. */
const STOP_DELAY = 25;

export function createApp(runtime: Runtime, close: () => Promise<void>) {
  const { store } = runtime;
  const control = controlOnly(runtime);
  const app = new Hono({ getPath: (request) => new URL(request.url).pathname })
    .onError(fail)
    .use(async (_, next) => {
      try {
        await next();
      } catch (error) {
        // Hono sends only Error instances to onError.
        return fail(error);
      }
    })
    .use(checkOrigin(runtime))
    .route('/', publicRoutes())
    .route('/', sessionRoutes(runtime))
    .post(
      '/api/open',
      control,
      jsonBody<{ source: string; network?: boolean }>(),
      async (c) => {
        const { source, network } = c.req.valid('json');
        ensure(typeof source === 'string', 'source is required');
        return c.json(
          await openSession(runtime, source, network === true),
          200,
          JSON_HEADERS,
        );
      },
    )
    .post('/api/stop', control, jsonBody(), (c) => {
      setTimeout(() => void close(), STOP_DELAY);
      return c.json({ stopped: true }, 200, JSON_HEADERS);
    })
    .get('/api/sessions', control, () =>
      json({
        sessions: store.list().map(({ id }) => store.view(id)),
        errors: store.errors(),
      }),
    );
  app.all('/api/sessions/*', control, unknownOperation);
  app.all('*', control, notFound);
  return app;
}

export type ControlApp = ApplyGlobalResponse<
  ReturnType<typeof createApp>,
  {
    [Status in ClientErrorStatusCode | ServerErrorStatusCode]: {
      json: ReturnType<typeof failure>;
    };
  }
>;
