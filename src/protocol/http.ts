/** Shared encoding for the agent wait stream. */
import type { WaitFrame } from './contracts';

export const WAIT_CONTENT_TYPE = 'application/x-ndjson';
const encoder = new TextEncoder();

/** A blank line can keep an idle HTTP wait open. */
export function encodeWaitFrame(frame: WaitFrame): Uint8Array<ArrayBuffer> {
  return encoder.encode(JSON.stringify(frame) + '\n');
}
