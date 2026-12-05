# Architecture

Humagent adds a feedback layer to a local page. The owner sends feedback from the page. The agent applies the feedback to the source and reports review states.

## Runtime

```mermaid
flowchart TD
    Owner[Owner] --> Browser[Injected browser client]
    Agent[Agent] --> CLI[Humagent CLI]
    Browser -->|Owner RPC| Bridge[Hono and oRPC]
    CLI <-->|Agent RPC and wait events| Bridge
    Bridge --> Core[Application operations]
    Core --> Domain[Artifact transitions and projections]
    Core --> Ports[Application ports]
    Runtime[Runtime] -. implements .-> Ports
    Runtime -->|Load and persist| Disk[Artifact JSON]
    Runtime -->|Read or proxy| Source[HTML file or local app]
    Runtime -->|Page and watch| Browser
    Runtime -->|Watch snapshot request| Core
```

The page server serves HTML or proxies the local app. It injects the browser client into the reviewed page. The client renders Humagent's controls in a shadow root in the top layer.

The control origin mounts the agent router and checks the control token. Each session origin mounts the owner router and checks its session key. The proxy strips Humagent credentials from requests to the app.

## Source map

| Path | Responsibility |
| --- | --- |
| `packages/shared/` | Defines portable constants and pure helpers. |
| `packages/shared/src/operation-id.ts` | Creates operation IDs and checks their deadlines. |
| `packages/shared/src/labels.ts` | Defines review and agent states, review state labels, report states, requested action kinds, and feedback modes. |
| `packages/shared/src/changes.ts` | Builds review context and change input. Checks change targets and keeps before-values for continuing changes. Checks whether a reply refers to the same page. |
| `packages/contracts/` | Defines stored, review, owner, and agent schemas and RPC errors. |
| `packages/contracts/src/capabilities.ts` | Defines the capability table with input and output schemas, descriptions, and error declarations. |
| `packages/core/src/artifact/` | Selects each write from the table in `transitions.ts` and builds views in `projections.ts`. Defines decisions in `reporting.ts`, `withdrawal.ts`, and `clarification.ts`. |
| `packages/core/src/artifact/operation-records.ts` | Records accepted writes and removes expired operation records. Finds retained detail and checks replay intent. |
| `packages/core/src/application/` | Owns the actor entry points and ports. `commitArtifact` saves each changed artifact and notifies watchers. `runtime-control.ts` stops the runtime. |
| `packages/core/src/application/feedback/` | Coordinates drafts, confirmation, publication, clarification, and withdrawal. |
| `packages/core/src/application/processing/` | Coordinates acquisition, reporting, and processing ownership. |
| `packages/core/src/application/artifacts/` | Manages source binding and cleanup. Builds status results and owner and watch snapshots in `queries.ts`. |
| `packages/rpc-client/` | Binds the owner and agent clients to an origin and credential through the oRPC Fetch link. |
| `packages/rpc-client/src/result.ts` | Exposes RPC result helpers and normalizes errors from malformed responses. |
| `packages/rpc-server/` | Derives the owner and agent routers from application entries. Mounts each router through the oRPC Fetch handler on Hono. |
| `apps/runtime/src/http/` | Starts the main server, binds loopback listeners, checks credentials, and maps failures to HTTP responses. |
| `apps/runtime/src/runtime.ts` | Connects the application ports to runtime adapters and stops the runtime. |
| `apps/runtime/src/runtime-discovery.ts` | Locks the data directory and writes the runtime discovery record. |
| `apps/runtime/src/control-client.ts` | Connects to the runtime or reads status from storage when the runtime is stopped. |
| `apps/runtime/src/settings.ts` | Reads runtime settings from the environment. |
| `apps/runtime/src/pages/` | Implements Pages. Binds session origins, notifies watchers, and closes sessions. Serves files or proxies local apps. Injects the browser client. |
| `apps/runtime/src/artifacts/` | Implements the artifact store and validates the artifact file format in `file-format.ts`. |
| `apps/runtime/src/storage.ts` | Writes JSON files atomically. |
| `apps/runtime/src/pages/session-ports.ts` | Reads and writes saved session ports. |
| `apps/browser/` | Runs the browser client, the join page, and built-in plugins. |
| `apps/browser/src/core/` | Manages the owner connection. Saves drafts and instruction, and sends feedback. |
| `apps/browser/src/page/` | Captures and resolves targets. Applies and undoes previews. |
| `apps/browser/src/ui/` | Renders the composer, selection editor, and review markers. The `kit/` holds common controls and styles. |
| `apps/browser/src/forms/` | Defines plugin fields and reads page form controls. |
| `apps/cli/` | Owns command presentation, opens the owner's page, and reports results to the agent. |
| `packages/contracts/src/protocol.ts` | Assembles the public `humagent/protocol` entry. |
| `examples/`, `test/` | Hold the demo and smoke suite. |
| `vite.config.ts` | Builds the browser entries, the CLI, and the public protocol. |

## Add a capability

Give each capability one contract entry with its input schema, output schema, description, and exact error map. Give each write one application operation and one artifact transition. For a read, use its projection. Derive the router and clients from the contract and application entries. Keep CLI presentation in the CLI. Derive its flags from the input schema and its presentation table. Derive namespace permission from the origin mount.

## Artifact

The artifact is the consistency boundary. One file holds its source binding, drafts, instruction, submissions, accepted reviews, the agent claim, and operation records. Each write decides its change with `apply` and saves the whole file. Writes to one artifact run one at a time. The store checks the expected version before it saves a record. A new artifact requires an unused ID.

The artifact owns these invariants:

- The artifact ID stays the same when the source binding changes. A running app is one artifact across its routes.
- The runtime keeps the artifact record through retention and cleanup. A person can delete its file to forget the artifact.
- Accepted reviews live in `artifact.reviews`. The store checks that review IDs are unique and that each submission names its reviews in `reviewIds`.
- The review array defines acquisition order. Send puts the instruction first, followed by reviews in draft order.
- The submission ID identifies the acceptance operation. A submission records the page, revision, source, and intent.
- Accepted content stays fixed. Reviews keep their state, conversation, and most recent acquiring claim.
- A draft edit or removal requires the current draft ID and version. Creating a keyed draft requires an unused key in its tool and source scope. An instruction edit requires the current instruction version.
- At most one agent claim is current. Its counter identifies each receipt it issued. Each Processing review identifies its current acquisition.
- Completed, Failed, and Withdrawn are final. A Blocked review continues after the owner replies to a human action, or after the current claim reports an external block again.
- Withdrawal and acquisition decide against the same stored review. A review that a receipt acquired cannot be withdrawn.
- Each accepted Send, Confirm, and Reply has one operation record in the same write. A repeated operation ID never creates new work.
- Completion sets the expiry deadline once. Expiry removes Completed reviews only.
- If removal leaves a review, the submission retains the applicable instruction text. The text moves from the removed review to the submission.
- A withdrawn instruction supplies no context. Removing the last review removes the submission.

These invariants need one atomic decision across drafts, reviews, the agent claim, and operation records. Withdrawal and acquisition share one decision boundary. Reply and the next delivery also share it. Split the artifact only when parts get independent lifecycles, or when a measurement shows write contention. Keep each invariant inside one decision after a split.

## Feedback lifecycle

Each review stores its tool, targets, changes, summary, context, data, and relation in one content value. The runtime supplies the source binding and change order. Acceptance keeps the review ID, draft version, and marker. Only drafts store the key and local editor input.

Send allocates a review ID for the instruction and sets its version to 1. It captures the Send context and stores the text in `summary.comment`. The instruction has no targets, changes, or marker. Only Send can create a review with the reserved `instruction` tool ID.

An external block can keep its current acquisition for a report. A human block requires a reply. Final states keep the decision time, and Completed also keeps its deadline.

All capabilities declare `UNAUTHORIZED`, `FORBIDDEN`, `PROTOCOL_MISMATCH`, `CONTENT_TYPE`, `TOO_LARGE`, `INVALID_JSON`, `INVALID_INPUT`, and `ERROR`.
Every capability except Stop also declares `NOT_FOUND` and `CORRUPT_ARTIFACT`.

| Operation | Actor | Precondition | Result | Additional errors |
| --- | --- | --- | --- | --- |
| Send | Owner | Current draft references and instruction version | Queue selected drafts and the applicable instruction. | `STALE_DRAFT`, `OPERATION_CONFLICT`, `INVALID_SELECTION`, `EMPTY_SEND`, `LIMIT_REACHED` |
| Confirm | Owner | Captured interaction and a current draft reference if editing | Queue one review in Live or save a draft in Collect. | `DRAFT_NOT_FOUND`, `STALE_DRAFT`, `OPERATION_CONFLICT`, `LIMIT_REACHED` |
| Save draft | Owner | No keyed draft in scope, or a current draft reference | Save a draft. | `STALE_DRAFT`, `OPERATION_CONFLICT`, `LIMIT_REACHED` |
| Remove draft, set instruction | Owner | Current draft reference or instruction version | Remove the draft or save the instruction. | `STALE_DRAFT` |
| Wait | Agent | Free artifact or current claim | Acquire up to 100 Queued reviews in order. An explicit wait with the current claim resumes the oldest unfinished receipt when the queue is empty. | `CLAIM_CONFLICT`, `LISTENER_ACTIVE`, `STALE_CLAIM`, `STALE_RECEIPT`, `INVALID_PATH`, `INTERRUPTED` |
| Withdraw | Owner | Queued review with no prior acquisition | Mark Withdrawn. Repeating the withdrawal keeps its time. | `NOT_WITHDRAWABLE`, `REVIEW_NOT_FOUND` |
| Respond | Agent | Current claim holds or held the review, or the review has an external block | Append a timed response. The review keeps its state. | `STALE_CLAIM`, `STALE_RECEIPT`, `REVIEW_NOT_FOUND` |
| Report | Agent | Current claim and receipt for this acquisition. An external block permits a report without a receipt. | Set Blocked, Completed, or Failed. Blocked links a response and whether the human must act. The runtime acknowledges repeated final states and identical blocks before it checks the receipt. | `STALE_CLAIM`, `STALE_RECEIPT`, `STALE_ACTION`, `FINAL_CONFLICT`, `REVIEW_NOT_FOUND` |
| Wait with `--done` | Agent | Receipt issued to the current claim for this artifact | Complete only Processing reviews under that receipt. Acknowledge an issued receipt with no Processing reviews. | Same as Wait |
| Reply | Owner | Matching outstanding human action | Append the clarification and queue the same review. Wake a registered wait. | `STALE_ACTION`, `REVIEW_NOT_FOUND`, `OPERATION_CONFLICT` |
| Release, transfer | Agent | Current claim | Release requeues Processing reviews. Transfer puts them in fresh receipts under the replacement claim. Both fence old receipts. | `STALE_CLAIM` |
| Rebind | Agent | Saved artifact and valid source | Change the artifact's source binding. | `INVALID_PATH` |
| View, status, query | Owner or agent | Access for the requested view | Project review state and hide expired detail. | — |
| Clear completed, clean | Owner or agent | Completed reviews or terminal reviews, respectively | Remove eligible detail. Preserve applicable instructions and artifact identity. | — |
| `findConfirmation` | Owner | Access to the artifact | Return `accepted` with the submission and review IDs, `unknown` if no Live Confirm matches, or `expired`. | — |
| Stop | Agent | Access to the runtime | Stop the runtime and retain saved artifacts. | — |

The runtime expires Completed detail at its retention deadline. Replay of Send, Confirm, or Reply returns `replayed` with its acknowledgment when retained detail matches.
Missing, superseded, or expired detail returns `already-processed`. Changed retained detail returns `OPERATION_CONFLICT`.

**Operation deadline.** A UUIDv7 operation ID can be at most 60 seconds ahead of the runtime clock. A later timestamp returns `INVALID_INPUT`. The deadline is the ID timestamp plus seven days, inclusive. After the deadline, a write, replay, or lookup returns `expired`. Each accepted operation stores its acceptance time and a reference to its detail. Committed writes, startup, and periodic maintenance remove operation records after their deadlines. Retention of Completed reviews does not change the operation deadline.

See [retention and cleanup](reference.md#server-and-storage).

A Confirm operation record keeps the captured intent and exact accepted review version. A replay with retained detail checks both.

After an uncertain Live Confirm, the next Confirm checks the operation record within the owner's artifact. The lookup reads only the record and returns a reference even after cleanup removes the review. An accepted reference settles the earlier intent and keeps newer input open. An unknown result lets the current Confirm proceed. A failed lookup keeps the earlier intent. A later review can link to the earlier review while it remains available on the same page.

## Plugin interactions

- Preview uses the page's change ordering and undo. It writes no draft or submission.
- Cancel restores the preceding confirmed preview. Close removes the temporary preview and aborts the view and field signals.
- Confirm keeps the view open. Built-in tools close after successful confirmation.
- The browser stores the feedback mode for each artifact in local storage on the session origin. New or reloaded tabs read the saved mode. Collect is the default. Open tabs keep their own mode until the owner changes it or reloads.
- Confirm captures the tab's intent before asynchronous work starts.
- Collect updates the same draft for a continuing interaction. Each continuing change keeps its original before-value.
- Live accepts one review in one durable write. An agent can acquire it later.
- An interaction that continues after acceptance links its next review to the accepted review.
- Page forms save drafts in both modes. Send accepts eligible drafts and the instruction together in both modes.

## Boundaries

- The bridge authenticates the actor and checks the matched contract namespace before it reads the RPC body.
- The owner entry point checks the session key against the actor's artifact.
- The CLI reads parameter metadata from the contract. The server validates inputs and streams wait events through the contract.
- Application operations use ports for storage, pages, sources, waiters, time, and IDs. They persist the accepted transition before they notify the owner or deliver feedback.
- `apply(artifact, write, at)` calculates a state transition. Operations load authoritative records through the storage port.
- The artifact store shares a read cache between scans and direct reads. Each read checks the file on disk.
- The store finds artifacts by source identity. The source port resolves file aliases and normalizes app routes. Wait checks for saved work before it validates a new binding.
- The store syncs the file and its directory before a save returns.
- Each workspace package declares its dependencies and exports. The root publishes the built product.
- The core imports runtime values from shared and types from contracts.
- The shared package has no dependencies. Lint and type checks enforce this boundary.
- The core and contracts compile with ECMAScript types. The browser app, portable server, and shared package compile with Web types. The browser build checks the modules that reach its entries.
- The browser app uses the owner client. The CLI uses the agent client. The runtime supplies the bridge with ports and authentication.
- The client controller guards commands before it starts asynchronous work. Views pass editor input, render results, and manage the DOM and focus.
- One plugin supplies one tool. The browser host injects the plugin API and validates plugin-specific fields and changes.
- The transport handles reviews uniformly. The server validates the envelope and enforces limits. It stores plugin data as JSON.
- The client controller saves one draft per page form key. See [draft-save queue](GLOSSARY.md) for save ordering.
- The owner session runs one write at a time.
- Send, Collect Confirm, and Reply can repeat the same operation ID. Live Confirm uses the operation lookup.
- Keep captured targets tied to their page and revision. Leave ambiguous matches unresolved.
- Previews change the browser DOM and can be undone. Never save a running app's DOM as source.
- Watch sends a fresh snapshot on each connection. A refused write requires a new action.

## Agent integrations

Evaluate Code Mode first for future agent integrations. Revisit a dedicated MCP adapter if an integration needs native MCP tools.

See [Protocol](reference.md#protocol) for the wire version and the public TypeScript entry.
