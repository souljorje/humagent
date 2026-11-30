import fs from 'node:fs';

/** Public health, workspace, and browser code routes. */
import { Hono } from 'hono';

import { asset, ASSET_PREFIX, noStore, WORKSPACE } from '@/server/assets';
import { version } from '@/server/version';
import { Failure } from '@/shared/validate';

import { fail, JSON_HEADERS } from './http';

const POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src http://127.0.0.1:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const WORKSPACE_HEADERS = noStore('text/html; charset=utf-8', {
  'referrer-policy': 'no-referrer',
  'content-security-policy': POLICY,
});
const READ = 'GET, HEAD';
const ASSET_PATH = `${ASSET_PREFIX}:asset{.*}` as const;

function methodNotAllowed(allow: string) {
  const response = fail(new Failure(405, 'METHOD', 'Method not allowed'));
  response.headers.set('allow', allow);
  return response;
}

export function publicRoutes() {
  // Hono uses the GET handler for HEAD and removes the body.
  const app = new Hono()
    .get('/health', (c) =>
      c.json({ app: 'humagent', pid: process.pid, version }, 200, JSON_HEADERS),
    )
    .get(ASSET_PATH, async ({ req }) => {
      const { body, headers } = await asset(req.path, { missingOnly: true });
      return new Response(body, { headers });
    })
    .get('/', ({ req }) =>
      req.method === 'GET'
        ? new Response(fs.readFileSync(WORKSPACE), {
            headers: WORKSPACE_HEADERS,
          })
        : methodNotAllowed('GET'),
    );
  // Keep method fallbacks out of the RPC schema.
  app.all('/health', () => methodNotAllowed(READ));
  app.all(ASSET_PATH, () => methodNotAllowed(READ));
  app.all('/', () => methodNotAllowed('GET'));
  return app;
}
