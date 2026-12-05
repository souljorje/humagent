import type {
  ArtifactReadError,
  OpenedArtifact,
  WaitResult,
} from '@humagent/contracts/agent';
import type { WatchSnapshot } from '@humagent/contracts/owner';
import type { Source } from '@humagent/contracts/primitives';

import type { Artifact, SourceIdentity } from '#artifact';

export interface ArtifactStorage {
  load(id: string): Artifact | undefined;
  scan(): {
    readonly artifacts: readonly Artifact[];
    readonly errors: readonly ArtifactReadError[];
  };
  readArtifactBySource(identity: SourceIdentity): Artifact | undefined;
  save(artifact: Artifact, expectedVersion: number | undefined): void;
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

export interface Listener {
  readonly result: Promise<WaitResult>;
  resolve(result: WaitResult): boolean;
  reject(error: unknown): boolean;
}

export interface Listeners {
  current(id: string): Listener | undefined;
  reserve(
    id: string,
    signal: WaitSignal,
    onAbort: (listener: Listener) => void,
  ): Listener;
}

export interface SourceBinding {
  readonly source: Source;
  readonly title: string;
}

export interface SourceTarget {
  readonly identity: SourceIdentity;
  readonly entry?: string;
  bind(): Promise<SourceBinding>;
}

export interface OpenPage {
  opened(entry?: string): OpenedArtifact;
}

interface Sources {
  resolve(value: string, network?: boolean): SourceTarget;
}

export interface Pages {
  open(artifact: Artifact): Promise<OpenPage>;
  notifyWatchers(
    id: string,
    project: () => WatchSnapshot,
  ): WatchSnapshot | undefined;
  close(id: string): void;
}

interface Ids {
  next(): string;
  credential(): string;
}

interface RuntimeControl {
  closing(): boolean;
  stop(): void;
}

export interface ApplicationPorts {
  readonly completedRetentionMs: number;
  readonly storage: ArtifactStorage;
  readonly pages: Pages;
  readonly sources: Sources;
  readonly listeners: Listeners;
  readonly ids: Ids;
  readonly runtime: RuntimeControl;
  now(): number;
}
