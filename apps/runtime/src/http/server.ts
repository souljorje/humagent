import fs from 'node:fs';
import path from 'node:path';

import {
  APP_NAME,
  type Health,
  HEALTH_PATH,
} from '@humagent/contracts/runtime-discovery';
import { registerAgentRpc } from '@humagent/rpc-server/rpc';
import { Hono } from 'hono';

import { closeRuntime, createRuntime, type Runtime } from '#runtime/runtime';
import { lockDirectory } from '#runtime/runtime-discovery';
import { version } from '#runtime/version';

import { authenticateAgent } from './auth';
import { type Env, listen } from './listener';
import { fail, JSON_HEADERS, notFound } from './response';

interface ServerOptions {
  directory: string;
  port?: number;
}

export async function createServer(options: ServerOptions) {
  const home = path.resolve(options.directory);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const directory = fs.realpathSync(home);
  const lock = lockDirectory(directory);
  let runtime: Runtime | undefined;
  try {
    const { runtime: state, ports } = createRuntime(directory, lock);
    runtime = state;
    const app = new Hono<Env>().onError(fail).notFound(notFound);
    app.get(HEALTH_PATH, () =>
      Response.json(
        { app: APP_NAME, pid: process.pid, version } satisfies Health,
        { headers: JSON_HEADERS },
      ),
    );
    registerAgentRpc(app, ports, (request) =>
      authenticateAgent(request, state.origin, state.token),
    );
    const { server, origin } = await listen(app, options.port);
    state.origin = origin;
    state.listener = server;
    lock.writeRecord({ origin, token: state.token, version });
    return { origin, close: () => closeRuntime(state) };
  } catch (error) {
    if (runtime) await closeRuntime(runtime);
    else lock.unlock();
    throw error;
  }
}
