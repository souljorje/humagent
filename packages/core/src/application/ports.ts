import type { OpenedSession, WaitResult } from '@humagent/contracts/schemas';
import type {
  LiveSnapshot,
  SessionReadError,
  Source,
} from '@humagent/contracts/values';

import type { Session } from '#session';

export interface Presence {
  readonly waiting: boolean;
  readonly working: boolean;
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

export type SourceTarget =
  | { readonly kind: 'file'; readonly value: string }
  | {
      readonly kind: 'url';
      readonly value: string;
      readonly host: string;
      readonly entry: string;
    };

export interface OpenPage {
  opened(entry?: string): OpenedSession;
}

export interface ApplicationPorts {
  readonly sessions: ReadonlyMap<string, Session>;
  readonly readErrors: readonly SessionReadError[];
  persist(id: string, session: Session | null): void;
  now(): number;
  newId(): string;
  newSessionKey(): string;
  sourceTitle(source: Source): string;
  identifySource(value: string): SourceTarget;
  resolveFile(value: string, network?: boolean): Promise<Source>;
  openPage(session: Session, target: SourceTarget): Promise<OpenPage>;
  presence(id: string): Presence;
  setWorking(id: string, working: boolean): void;
  waiter(id: string): Waiter | undefined;
  reserve(
    id: string,
    signal: WaitSignal,
    onAbort: (waiter: Waiter) => void,
  ): Waiter;
  publish(id: string, snapshot: () => LiveSnapshot, removed: boolean): void;
  closing(): boolean;
  stop(): void;
}
