/** Addresses and messages shared by the server, CLI, and in-page client. */
import type * as z from 'zod/mini';

import type { errorBody, waitEvent } from './schemas';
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
  OpenedArtifact,
  OpenOnlyResult,
  WaitResult,
} from './schemas';

export const PROTOCOL_VERSION = '5';
export const PROTOCOL_HEADER = 'x-humagent-protocol';
export const PROTOCOL_CHANGED =
  'Humagent protocol changed. Restart the runtime and reload the page.';

export const RESERVED_PATH = '/__humagent';
export const RPC_PATH = `${RESERVED_PATH}/rpc`;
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

export type WaitEvent = Readonly<z.infer<typeof waitEvent>>;
