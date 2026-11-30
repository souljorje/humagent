/** Operations on one session. Workspace writes return its fresh view. */
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';

import { pageServer, type Runtime, snapshot } from '@/server/runtime';
import { SESSION_HEADER, SESSION_PARAM } from '@/shared/api';
import type { NewReview, SavedReview } from '@/shared/feedback';
import type { Json } from '@/shared/json';
import { ensure } from '@/shared/validate';

import { sessionAccess, unknownOperation } from './access';
import { json, jsonBody } from './http';
import { waitResponse } from './wait';

type Save = Pick<SavedReview, 'revision' | 'key' | 'marker' | 'local'> & {
  review: NewReview;
};
type Edit = { revision: string; comment: string; data?: Json };
type RevisionQuery = { query: { revision?: string } };

const revisionQuery = createMiddleware<
  {},
  string,
  { in: RevisionQuery; out: RevisionQuery }
>(async ({ req }, next) => {
  req.addValidatedData('query', { revision: req.query('revision') });
  await next();
});

async function send(runtime: Runtime, id: string, revision: unknown) {
  const { store } = runtime;
  const page = await pageServer(runtime, id);
  await page.checkRevision();
  const { ended, agent } = store.view(id);
  ensure(
    ended || agent !== 'idle',
    'Connect an agent before sending feedback.',
    'AGENT_UNAVAILABLE',
    409,
  );
  return store.send(id, revision);
}

async function view(runtime: Runtime, id: string) {
  return { session: await snapshot(runtime, id) };
}

export function sessionRoutes(runtime: Runtime) {
  const { store } = runtime;
  const workspace = sessionAccess(runtime, true);
  const control = sessionAccess(runtime, false);
  // Exact workspace paths keep their key policy for unsupported methods.
  return new Hono()
    .basePath(`/api/sessions/${SESSION_PARAM}`)
    .get('/', workspace, async (c) => {
      const id = c.req.param('id');
      if (c.req.header(SESSION_HEADER)) runtime.viewed.set(id, Date.now());
      return json(await snapshot(runtime, id));
    })
    .all('/', workspace, unknownOperation)
    .post('/reviews', workspace, jsonBody<Save>(), async (c) => {
      const id = c.req.param('id');
      const reviewId = store.addReview(id, c.req.valid('json'));
      return json({ reviewId, ...(await view(runtime, id)) });
    })
    .all('/reviews', workspace, unknownOperation)
    .patch('/reviews/:review', workspace, jsonBody<Edit>(), async (c) => {
      const { id, review } = c.req.param();
      store.editReview(id, review, c.req.valid('json'));
      return json(await view(runtime, id));
    })
    .delete('/reviews/:review', workspace, revisionQuery, async (c) => {
      const { id, review } = c.req.param();
      store.removeReview(id, review, c.req.valid('query').revision);
      return json(await view(runtime, id));
    })
    .all('/reviews/:review', workspace, unknownOperation)
    .put(
      '/instruction',
      workspace,
      jsonBody<{ instruction: string }>(),
      async (c) => {
        const id = c.req.param('id');
        store.setInstruction(id, c.req.valid('json').instruction);
        return json(await view(runtime, id));
      },
    )
    .all('/instruction', workspace, unknownOperation)
    .post('/send', workspace, jsonBody<{ revision?: string }>(), async (c) => {
      const id = c.req.param('id');
      const feedback = await send(runtime, id, c.req.valid('json').revision);
      return json({ feedback, ...(await view(runtime, id)) });
    })
    .all('/send', workspace, unknownOperation)
    .post('/page', workspace, jsonBody<{ documentId: string }>(), async (c) => {
      const id = c.req.param('id');
      const page = await pageServer(runtime, id);
      page.activate(c.req.valid('json').documentId);
      return json(await view(runtime, id));
    })
    .all('/page', workspace, unknownOperation)
    .post('/end', workspace, jsonBody(), async (c) => {
      const id = c.req.param('id');
      store.end(id);
      return json(await view(runtime, id));
    })
    .all('/end', workspace, unknownOperation)
    .post('/complete', control, jsonBody<{ receipt: string }>(), (c) => {
      const id = c.req.param('id');
      store.complete(id, c.req.valid('json').receipt);
      return json(store.view(id));
    })
    .post('/wait', control, jsonBody(), ({ req }) =>
      waitResponse(req.raw, store, req.param('id')),
    )
    .all('/:operation{.+}', control, unknownOperation);
}
