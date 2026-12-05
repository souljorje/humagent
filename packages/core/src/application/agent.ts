import { clean } from '#application/artifacts/cleanup';
import { query, status } from '#application/artifacts/queries';
import { rebind } from '#application/artifacts/source-binding';
import { wait } from '#application/processing/acquisition';
import { releaseAgentClaim } from '#application/processing/ownership';
import { report, respond } from '#application/processing/reporting';

import { stop } from './runtime-control';

export const agent = {
  clean,
  query,
  status,
  rebind,
  wait,
  release: releaseAgentClaim,
  transfer: releaseAgentClaim,
  report,
  respond,
  stop,
};
