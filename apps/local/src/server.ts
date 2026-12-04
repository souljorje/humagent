import fs from 'node:fs';
import path from 'node:path';

import { APP_NAME, type Health, HEALTH_PATH } from '@humagent/contracts/local';
import { registerRpc } from '@humagent/server/rpc';
import { Hono } from 'hono';

import { fail, JSON_HEADERS, notFound } from '#local/response';

import { authenticate } from './auth';
import { type Env, listen } from './listener';
import { claimDirectory } from './record';
import { closeRuntime, createRuntime, type Runtime } from './runtime';
import { version } from './version';

export { MAX_PORT } from '@humagent/contracts/local';

interface ServerOptions {
  directory: string;
  port?: number;
}

export async function createServer(options: ServerOptions) {
  const home = path.resolve(options.directory);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const directory = fs.realpathSync(home);
  const claim = claimDirectory(directory);
  let runtime: Runtime | undefined;
  try {
    const { runtime: state, ports } = createRuntime(directory, claim);
    runtime = state;
    const app = new Hono<Env>().onError(fail).notFound(notFound);
    app.get(HEALTH_PATH, () =>
      Response.json(
        { app: APP_NAME, pid: process.pid, version } satisfies Health,
        { headers: JSON_HEADERS },
      ),
    );
    registerRpc(app, ports, (request) =>
      authenticate(request, state.origin, {
        role: 'agent',
        token: state.token,
      }),
    );
    const { server, origin } = await listen(app, options.port);
    state.origin = origin;
    state.listener = server;
    claim.publish({ origin, token: state.token, version });
    return { origin, close: () => closeRuntime(state) };
  } catch (error) {
    if (runtime) await closeRuntime(runtime);
    else claim.release();
    throw error;
  }
}
