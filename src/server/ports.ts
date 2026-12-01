/**
 * The last port of each session origin. The owner key lives in the storage of
 * that origin, so an open tab reconnects only when the port stays the same.
 * Reuse is best-effort: a busy port gives a new origin.
 */
import fs from 'node:fs';
import path from 'node:path';

import { writeJson } from '@/server/storage';

const portsFile = (home: string) => path.join(home, 'ports.json');

const isPort = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) < 65536;

/** Read the saved ports. Ignore a missing or invalid file. */
export function readPorts(home: string): Map<string, number> {
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(portsFile(home), 'utf8'));
    if (!saved || typeof saved !== 'object' || Array.isArray(saved))
      return new Map();
    return new Map(
      Object.entries(saved).filter((entry): entry is [string, number] =>
        isPort(entry[1]),
      ),
    );
  } catch {
    return new Map();
  }
}

/** Save the ports. A failed write only loses the reuse. */
export function writePorts(home: string, ports: ReadonlyMap<string, number>) {
  try {
    writeJson(portsFile(home), Object.fromEntries(ports));
  } catch {
    // The next start takes a free port.
  }
}
