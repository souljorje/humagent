/** Addresses and messages shared by the server, CLI, and in-page client. */
import type * as z from 'zod/mini';

import type { errorBody, waitFrame } from './schemas';
import type { LiveSnapshot } from './values/index';

export { AGENT_STATES } from './values/index';
export type {
  AgentView,
  LiveSnapshot,
  OwnerActivity,
  OwnerSnapshot,
  StatusResult,
} from './values/index';

export type {
  DeliveredFeedback,
  Delivery,
  OpenedSession,
  OpenOnlyResult,
  WaitResult,
} from './schemas';

export const PROTOCOL_VERSION = '2';
export const PROTOCOL_HEADER = 'x-humagent-protocol';

export const RESERVED_PATH = '/__humagent';
export const WAIT_CONTENT_TYPE = 'application/x-ndjson';
export const RPC_PATH = `${RESERVED_PATH}/rpc`;
export const RPC_ROUTE = `${RPC_PATH}/:operation`;
export const OPEN_PATH = `${RESERVED_PATH}/open`;
export const LIVE_PATH = `${RESERVED_PATH}/live`;
export const LIVE_HEARTBEAT_MS = 5000;

export const OWNER_KEY_STORAGE = 'humagent.sessionKey';
export const OWNER_KEY_HEADER = 'x-humagent-session';
/** Offer this subprotocol first, followed by the prefixed session key. */
export const LIVE_PROTOCOL = `humagent.v${PROTOCOL_VERSION}`;
export const LIVE_KEY_PREFIX = 'humagent.key.';

export interface OwnerBootstrap {
  readonly origin: string;
  /** Stable identity of this source page across session origins. */
  readonly page: string;
  readonly revision: string;
  /** The package version of the server that served this page. */
  readonly serverVersion: string;
}

export interface JoinBootstrap {
  readonly sourcePath: string;
}

export type LiveMessage =
  | ({
      readonly event: 'snapshot';
      readonly serverVersion: string;
    } & LiveSnapshot)
  | { readonly event: 'heartbeat' }
  /** The current revision of the page that the socket views. */
  | { readonly event: 'revision'; readonly revision: string };

export type ErrorBody = Readonly<z.infer<typeof errorBody>>;

export type WaitFrame = Readonly<z.infer<typeof waitFrame>>;
export type WaitEvent = Exclude<WaitFrame, { event: 'error' }>;
