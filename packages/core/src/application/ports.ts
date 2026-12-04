import type { Roles } from '@humagent/contracts/roles';
import type {
  ArtifactReadError,
  AttemptConflict,
  LiveSnapshot,
  OpenedArtifact,
  Source,
  WaitResult,
} from '@humagent/contracts/schemas';

import type { Artifact } from '#artifact';

export interface ArtifactStorage {
  load(id: string): Artifact | undefined;
  scan(): {
    readonly artifacts: readonly Artifact[];
    readonly errors: readonly ArtifactReadError[];
  };
  save(artifact: Artifact, previous?: Artifact): void;
  remove(artifact: Artifact): void;
}

export interface Notifications {
  publish(id: string, snapshot: LiveSnapshot): void;
  viewing(id: string): boolean;
  retire(id: string): void;
}

export interface WaitSignal {
  readonly aborted: boolean;
  addEventListener(
    type: 'abort',
    listener: () => void,
    options: { readonly once: boolean },
  ): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

export interface Waiter {
  readonly result: Promise<WaitResult>;
  resolve(result: WaitResult): boolean;
  reject(error: unknown): boolean;
}

export interface Waiters {
  current(id: string): Waiter | undefined;
  reserve(
    id: string,
    signal: WaitSignal,
    onAbort: (waiter: Waiter) => void,
  ): Waiter;
  conflictCommands(
    id: string,
    from: string,
    to: string,
  ): Pick<AttemptConflict, 'transferCommand' | 'waitCommand'>;
}

export type SourceTarget =
  | { readonly kind: 'file'; readonly value: string }
  | {
      readonly kind: 'url';
      readonly value: string;
      readonly host: string;
      readonly entry: string;
    };

export interface OpenPage {
  opened(entry?: string): OpenedArtifact;
}

export interface Sources {
  title(source: Source): string;
  identify(value: string): SourceTarget;
  resolveFile(value: string, network?: boolean): Promise<Source>;
  open(artifact: Artifact): Promise<OpenPage>;
}

export interface Ids {
  next(): string;
  credential(): string;
}

export interface RuntimeControl {
  closing(): boolean;
  stop(): void;
}

export interface ApplicationPorts {
  readonly roles: Roles;
  readonly storage: ArtifactStorage;
  readonly notifications: Notifications;
  readonly sources: Sources;
  readonly waiters: Waiters;
  readonly ids: Ids;
  readonly runtime: RuntimeControl;
  now(): number;
}
