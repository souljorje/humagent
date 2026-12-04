/** Addresses and messages shared by the server, CLI, and in-page client. */
export type {
  AgentView,
  DeliveredFeedback,
  Delivery,
  ErrorBody,
  JoinBootstrap,
  LiveMessage,
  LiveSnapshot,
  OpenedArtifact,
  OpenOnlyResult,
  OwnerActivity,
  OwnerBootstrap,
  OwnerSnapshot,
  StatusResult,
  WaitEvent,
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

export const protocolHeaders = { [PROTOCOL_HEADER]: PROTOCOL_VERSION };
export const privateHeaders = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};
