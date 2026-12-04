/** Addresses and messages shared by the server, CLI, and in-page client. */
export type {
  AgentView,
  DeliveredFeedback,
  Delivery,
  ErrorBody,
  OpenedArtifact,
  OpenOnlyResult,
  StatusResult,
  WaitEvent,
  WaitResult,
} from './agent';
export type {
  JoinBootstrap,
  LiveMessage,
  LiveSnapshot,
  OwnerActivity,
  OwnerBootstrap,
  OwnerSnapshot,
} from './owner';

export const PROTOCOL_VERSION = '10';
export const PROTOCOL_HEADER = 'x-humagent-protocol';
export const PROTOCOL_CHANGED =
  'Humagent protocol changed. Restart the runtime and reload the page.';

export const RESERVED_PATH = '/__humagent';
export const BROWSER_ENTRY = {
  main: 'main',
  join: 'join',
  capture: 'capture',
} as const;
export const RPC_PATH = `${RESERVED_PATH}/rpc`;
export const OPEN_PATH = `${RESERVED_PATH}/open`;
export const LIVE_PATH = `${RESERVED_PATH}/live`;
export const LIVE_HEARTBEAT_MS = 5000;
export const OWNER_POLICY_CLOSE = 1008;

export const BOOTSTRAP_ID = '__humagent-bootstrap';
export const OWNER_KEY_STORAGE = 'humagent.sessionKey';
export const OWNER_KEY_HEADER = 'x-humagent-session';
/** Offer this subprotocol first, followed by the prefixed session key. */
export const LIVE_PROTOCOL = `humagent.v${PROTOCOL_VERSION}`;
export const LIVE_KEY_PREFIX = 'humagent.key.';

export const CONTENT_TYPE_HEADER = 'content-type';
export const WEBSOCKET_PROTOCOL_HEADER = 'sec-websocket-protocol';
export const JSON_MIME = 'application/json';
export const CACHE_CONTROL_HEADER = 'cache-control';
export const NO_STORE = 'no-store';
export const protocolHeaders = { [PROTOCOL_HEADER]: PROTOCOL_VERSION };
export const privateHeaders = {
  [CACHE_CONTROL_HEADER]: NO_STORE,
  'x-content-type-options': 'nosniff',
};
export const rpcResponseHeaders = { ...privateHeaders, ...protocolHeaders };
