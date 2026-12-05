/**
 * The last port of each session origin. The owner key lives in the storage of
 * that origin, so an open tab reconnects only when the port stays the same.
 * Reuse is best-effort: a busy port gives a new origin.
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  type StoredPorts,
  storedPorts,
} from '@humagent/contracts/runtime-discovery';
import { attempt } from '@humagent/shared';

import { writeJson } from '#runtime/storage';

const portsFile = (home: string) => path.join(home, 'ports.json');

/** Read the saved ports. Ignore a missing or invalid file. */
export function readPorts(home: string): Map<string, number> {
  const [error, parsed] = attempt(() =>
    storedPorts.safeParse(JSON.parse(fs.readFileSync(portsFile(home), 'utf8'))),
  );
  return new Map(error || !parsed.success ? [] : Object.entries(parsed.data));
}

/** Save the ports. A failed write only loses the reuse. */
export function writePorts(home: string, ports: ReadonlyMap<string, number>) {
  try {
    const saved: StoredPorts = Object.fromEntries(ports);
    writeJson(portsFile(home), saved);
  } catch {
    // The next start takes a free port.
  }
}
