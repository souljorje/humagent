import type { Json } from '@humagent/shared';
import type * as z from 'zod/mini';

export type ReadonlyData<T> = [Json] extends [T]
  ? T
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T;

export type Infer<S extends z.ZodMiniType> = ReadonlyData<z.infer<S>>;
