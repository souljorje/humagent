import type { WatchSnapshot } from '@humagent/contracts/owner';

import { ownerSnapshot, watchSnapshot } from '#application/artifacts/queries';
import { apply, type Artifact, type WriteRequest } from '#artifact';
import { artifactProgress } from '#artifact/projections';

import type { ApplicationPorts } from './ports';

export function notifyWatchers(ports: ApplicationPorts, artifact: Artifact) {
  return ports.pages.notifyWatchers(artifact.id, () =>
    watchSnapshot(ports, artifact),
  );
}

export type WriteInput<T extends WriteRequest['type']> = Omit<
  Extract<WriteRequest, { type: T }>,
  'type'
>;

export function persistArtifactTransition<const I extends WriteRequest>(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: I,
) {
  const result = apply(artifact, input, ports.now());
  if (result.artifact !== artifact)
    ports.storage.save(result.artifact, artifact.version);
  return result;
}

export function commitArtifact<const I extends WriteRequest>(
  ports: ApplicationPorts,
  artifact: Artifact,
  input: I,
) {
  const result = persistArtifactTransition(ports, artifact, input);
  const snapshot =
    result.artifact === artifact
      ? undefined
      : notifyWatchers(ports, result.artifact);
  return { ...result, snapshot };
}

export function ownerReplySnapshot(
  ports: ApplicationPorts,
  {
    artifact,
    snapshot,
  }: {
    readonly artifact: Artifact;
    readonly snapshot: WatchSnapshot | undefined;
  },
) {
  if (!snapshot) return ownerSnapshot(ports, artifact);
  return { version: snapshot.version, artifact: snapshot.artifact };
}

export function committedProgress(
  ports: Pick<ApplicationPorts, 'now'>,
  artifact: Artifact,
  snapshot?: WatchSnapshot,
) {
  return snapshot?.artifact.progress ?? artifactProgress(artifact, ports.now());
}
