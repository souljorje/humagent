import { isPlainObject } from '@humagent/shared';
import * as z from 'zod/mini';

import type { Infer } from './infer';

export const HEALTH_PATH = '/health';
export const APP_NAME = 'humagent';
export const MAX_PORT = 65535;

const lockRecord = z.strictObject({
  pid: z.int().check(z.positive()),
});
const server = z.object({
  ...lockRecord.shape,
  origin: z.string().check(z.regex(/^http:\/\/127\.0\.0\.1:[0-9]+$/)),
  token: z.string().check(z.minLength(1)),
  version: z.string(),
});
export const directoryRecord = z.union([
  server,
  z.extend(lockRecord, { origin: z.optional(z.never()) }),
]);
export type DirectoryRecord = Infer<typeof directoryRecord>;
export type ServerRecord = Infer<typeof server>;

export const health = z.object({
  app: z.literal(APP_NAME),
  pid: lockRecord.shape.pid,
  version: server.shape.version.check(z.minLength(1)),
});
export type Health = Infer<typeof health>;

const port = z.int().check(z.gte(1), z.lte(MAX_PORT));
export const storedPorts = z.pipe(
  z.custom<Readonly<Record<string, unknown>>>(isPlainObject),
  z.transform((input) =>
    Object.fromEntries(
      Object.entries(input).flatMap(([id, value]) => {
        const parsed = port.safeParse(value);
        return parsed.success ? [[id, parsed.data] as const] : [];
      }),
    ),
  ),
);
export type StoredPorts = Infer<typeof storedPorts>;
