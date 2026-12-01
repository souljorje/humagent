import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { Hono } from 'hono';

import { loadAssets } from './assets';
import { fail, JSON_HEADERS, notFound } from './bridge/http';
import { registerRpc } from './bridge/rpc';
import { type Env, listen } from './listener';
import { claimDirectory } from './record';
import { closeRuntime, sweepIdle, type Runtime } from './runtime';
import { openStore } from './sessions/store';
import { version } from './version';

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
    const state: Runtime = {
      directory,
      claim,
      assets: loadAssets(),
      token: randomBytes(32).toString('hex'),
      store: openStore(directory),
      pages: new Map(),
      retired: new Set(),
      waiting: new Map(),
      working: new Set(),
      origin: '',
    };
    runtime = state;
    const app = new Hono<Env>().onError(fail).notFound(notFound);
    app.get('/health', () =>
      Response.json(
        { app: 'humagent', pid: process.pid, version, rpcStop: true },
        { headers: JSON_HEADERS },
      ),
    );
    registerRpc(
      app,
      state,
      { role: 'agent', token: state.token },
      () => state.origin,
    );
    const { server, origin } = await listen(app, options.port);
    state.origin = origin;
    state.listener = server;
    claim.publish({ origin, token: state.token, version });
    state.sweep = setInterval(sweepIdle, 60_000, state).unref();
    return { origin, close: () => closeRuntime(state) };
  } catch (error) {
    if (runtime) await closeRuntime(runtime);
    else claim.release();
    throw error;
  }
}
