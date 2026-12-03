import type { ServerResponse } from 'node:http';

import { failure, failureStatus, JSON_HEADERS } from '@humagent/server/http';

export function sendFailure(response: ServerResponse, error: unknown) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(failureStatus(error), JSON_HEADERS);
  response.end(JSON.stringify(failure(error)));
}
