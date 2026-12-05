# Architecture principles

These principles constrain every change. [Architecture](architecture.md) describes the current layers. The invariants and code rules in [`AGENTS.md`](../AGENTS.md) also apply.

## Product

- Humagent supplies interaction, review, state, and delivery. It does not run agents, render apps, or own source.
- The reviewed interface can be different for each task. Humagent must not need a change for it.
- A new task-specific interaction is new page content or a plugin. It is not a new server handler.
- Normal application behavior has priority. Basic review needs no change to the reviewed source.
- Core features work locally, without external infrastructure.
- Navigation, selection, and exploration stay in the browser. Only deliberate input goes to the runtime.

## Layers and dependencies

- The domain is pure. It takes explicit state and read-only inputs, and it has no side effects.
- An application operation coordinates one use case: access, domain decisions, persistence, and notifications.
- Application operations reach effects only through ports. The core owns the ports. Adapters implement them.
- The core never imports an adapter, a transport, or a framework for HTTP, RPC, storage, or UI.
- The transport validates shapes, establishes the actor, and maps failures to statuses. It holds no business rules.
- Views render state and call intention-level actions. They hold no business rules.
- Node.js, Bun, and cloud APIs stay in runtime adapters. Portable modules use Web-standard APIs.
- Browser code never imports server code, storage, or the agent's privileged client.
- Organize the core by domain concept and use case, not by technical mechanism.
- Enforce each boundary with a tool, such as a lint rule or package exports. A comment is not a boundary.

## One source of truth

- Define each schema, operation, permission rule, and name once. Derive the other forms from it.
- In code, give each repeated value one shared constant. This applies to versions, codes, messages, paths, header names, limits, and labels.
- Read the supported Node.js and Bun versions from `engines` in `package.json`. Never write a version as a literal in code.
- Validate the shape once, at the boundary. The domain checks meaning and limits. Do not check a rule twice.
- Each kind of state has one writable owner:

| State | Owner |
| --- | --- |
| Unconfirmed editor input | The local editor |
| Temporary previews | The client's preview engine |
| Saved drafts and accepted work | The runtime and its durable store |
| Server state in the browser | A read-only projection of the runtime's state |
| Command guards in progress | The client controller |

- A browser cache of server state is never a second writable owner.

## Durability and delivery

- Persist accepted work before you acknowledge it.
- Correctness never depends on process memory. Rebuild caches and connections from durable state.
- Keep recoverable input until the runtime acknowledges it. An acknowledgment clears only the version that it accepted.
- Accepted content does not change. A correction is new feedback that refers to the earlier feedback.
- A repeat-safe command carries a stable operation ID. Equal content is not a duplicate.
- Humagent does not retry a write automatically. A refused write shows its reason.
- Delivery can repeat. Stable IDs and exact receipts prevent double processing.
- A reconnecting client loads a fresh snapshot of the runtime's state. It does not depend on each notification.
- Identify the stored format and the protocol version. Report unsupported or damaged data clearly, and keep it on disk. Never replace it with empty state.
- Bump the protocol version for each wire shape change. Bump the stored format version for each stored shape change.
- Breaking changes are allowed. Do not add migrations, adapters, or compatibility copies.
- Do not add compatibility code: fallbacks for older runtimes or browsers, aliases for old names, deprecated fields, or handling for older data or protocols.
- A workaround for a bug in a supported browser or runtime is not compatibility code. Name the bug in a comment.

## Context and authority

- Feedback keeps the reviewed revision, its targets, and the instruction that applied. A selector alone is not enough.
- When the resolver finds equal candidates for a target, it leaves the target unresolved. It never guesses.
- One runtime owns the accepted state of a review. One agent processes an artifact at a time.
- The lifetime of a connection does not define access or processing ownership.
- The authoritative side checks access on every path. UI checks control only what the UI shows.
- Plugins are trusted code. A plugin acts for the current participant and adds no authority.
- A shadow root and UI checks are not a sandbox. Page scripts on the session origin can act for the owner.

## Simplicity

- Build only for needs that exist. Add no speculative layer, option, or abstraction.
- Use the chosen library's public features before you build an equivalent. Never read a library's private fields.
- Do not add a generic repository, event sourcing, or a dependency-injection container.
- Add an extension contract only at a real extension point. First-party operations are ordinary modules.
- Add a dependency only when it removes more complexity than it adds.
- Keep browser entries small. Use separate entry points and type-only imports. Measure the built assets.
- Publish one `humagent` package. Internal packages stay private.
- Verify behavior with the smoke suite. Follow the [test policy](development.md#tests).
