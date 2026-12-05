import { clean } from '#application/artifacts/cleanup';
import { query, status } from '#application/artifacts/queries';
import { rebind } from '#application/artifacts/source-binding';
import { wait } from '#application/processing/acquisition';
import { release, transfer } from '#application/processing/ownership';
import { report, respond } from '#application/processing/reporting';

import { stop } from './runtime-control';

export const agent = {
  clean,
  query,
  status,
  rebind,
  wait,
  release,
  transfer,
  report,
  respond,
  stop,
};
