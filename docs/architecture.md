# Architecture

Humagent adds a feedback layer to a local page. The owner sends feedback from the page. The agent applies it to the source and reports outcomes.

## Runtime

```mermaid
flowchart TD
    Owner[Owner] --> Browser[Injected browser client]
    Agent[Agent] --> CLI[Humagent CLI]
    Browser -->|Owner RPC| Bridge[Hono and oRPC]
    CLI <-->|Agent RPC and wait events| Bridge
    Bridge --> Core[Application operations]
    Core --> Model[Pure artifact model]
    Core --> Ports[Application ports]
    Local[Local runtime] -. implements .-> Ports
    Local -->|Load and persist| Disk[Artifact JSON]
    Local -->|Read or proxy| Source[HTML file or local app]
    Local -->|Page and WebSocket snapshots| Browser
    Local -->|Owner live view| Core
```

The page server serves HTML or proxies the local app. It injects the browser client into the reviewed page. The client renders Humagent's controls in a shadow root in the top layer.

The agent uses the main server origin and a control token. The owner uses the session origin and a session key. The proxy strips Humagent credentials from requests to the app.

## Source map

| Path | Responsibility |
| --- | --- |
| `packages/shared/` | Defines portable constants and pure helpers. |
| `packages/contracts/` | Defines schemas, inferred types, the oRPC contract, roles, errors, and CLI metadata. |
| `packages/core/` | Defines pure artifact transitions in `src/artifact/`. Owns actor policy, ports, and application operations in `src/application/`. |
| `packages/client/` | Binds the owner and agent clients to an origin and credential through the oRPC Fetch link. |
| `packages/server/` | Mounts the oRPC Fetch handler on Hono. Binds each capability to an application operation. |
| `apps/local/` | Binds loopback listeners, authenticates credentials, and discovers the main server. |
| `apps/local/src/pages/` | Serves files, proxies local apps, injects the client, and publishes owner snapshots. |
| `apps/local/src/artifacts/` | Implements the artifact store. |
| `apps/workspace/` | Runs the browser client, the join page, and built-in plugins. |
| `apps/workspace/src/core/` | Tracks the connection and snapshot. Saves drafts and instruction, and sends feedback. |
| `apps/workspace/src/page/` | Captures and resolves targets. Applies and undoes previews. |
| `apps/workspace/src/ui/` | Renders the composer, selection editor, and review markers. The `kit/` holds common controls and styles. |
| `apps/workspace/src/forms/` | Defines plugin fields and reads page form controls. |
| `apps/cli/` | Opens the owner's page and reports results to the agent. |
| `packages/contracts/src/protocol.ts` | Assembles the public `humagent/protocol` entry. |
| `examples/`, `test/` | Hold the demo and smoke suite. |
| `vite.config.ts` | Builds the browser entries, the CLI, and the public protocol. |

## Feedback lifecycle

```mermaid
flowchart LR
    Interaction -->|Confirm in Collect| Draft
    Interaction -->|Confirm in Live| Submission[Durable submission]
    Draft -->|Send| Submission
    Submission -->|Agent acquires work| Receipt[Receipt for one processing attempt]
    Receipt -->|Agent reports| Outcome[Review and instruction outcomes]
    Outcome -->|Owner or agent cleans| Removed[Reported work removed]
```

- An artifact has a stable ID and one current source binding. Rebinding preserves existing review context and retires access on the old origin.
- Every review keeps its captured source, page, revision, and targets. The runtime stores no source snapshot.
- A submission stores its operation ID and revision. It retains enough information to recognize the same acceptance request.
- A processing attempt owns its receipts until release or transfer. A receipt identifies its reviews and any instruction that needs an outcome.
- Owner views and agent queries project the durable record. A new connection receives the current state.
- See [command and storage rules](reference.md#commands) for processing and cleanup.

## Plugin interactions

- Preview uses the page's change ordering and undo. It writes no draft or submission.
- Cancel restores the preceding confirmed preview. Close removes the temporary preview and aborts the view and field signals.
- Confirm keeps the view open. Built-in tools close after successful confirmation.
- The runtime stores the feedback mode per artifact. Confirm checks that the owner's displayed mode matches it.
- Collect updates the same draft for a continuing interaction. Each continuing change keeps its original before-value.
- Live accepts one review in one durable write. An agent can acquire it later.
- An interaction that continues after acceptance links its next review to the accepted review.
- Page forms save drafts in both modes. Send accepts those drafts and the instruction.

## Boundaries

- The bridge authenticates the actor and checks the contract role table before it reads the RPC body.
- The application uses the same role table and scopes owner operations to the actor's artifact.
- The CLI reads parameter metadata from the contract. The server validates inputs and streams wait events through the contract.
- Application operations use ports for storage, notifications, sources, waiters, time, and IDs. They persist the accepted transition before they notify the owner or deliver feedback.
- `apply(artifact, write)` calculates a state transition. Operations load authoritative records through the storage port.
- The artifact store shares a read cache between scans and direct reads. Each read checks the file on disk.
- Writes check that the file still matches the loaded record. The store syncs the file and its directory before a save returns.
- Each workspace package declares its dependencies and exports. The root publishes the built product.
- The core imports runtime values from shared and types from contracts. The local runtime supplies the role table to the core.
- The shared package has no dependencies. Lint and type checks enforce this boundary.
- The core and contracts compile with ECMAScript types. The workspace, portable server, and shared package compile with Web types. The browser build checks the modules that reach its entries.
- The workspace uses the owner client. The CLI uses the agent client. The local runtime supplies the bridge with ports and authentication.
- The client controller guards commands before it starts asynchronous work. Views pass editor input, render results, and manage the DOM and focus.
- One plugin supplies one tool. The browser host injects the plugin API and validates plugin-specific fields and changes.
- The transport handles reviews uniformly. The server validates the envelope and enforces limits. It stores plugin data as JSON.
- The client controller saves one draft per page form key. See [draft-save queue](GLOSSARY.md) for save ordering.
- The owner session runs one write at a time.
- A later Confirm checks an uncertain Live confirmation against a fresh owner view. Send and Collect can repeat the same operation ID.
- Keep captured targets tied to their page and revision. Leave ambiguous matches unresolved.
- Previews change the browser DOM and can be undone. Never save a running app's DOM as source.
- The owner WebSocket sends a fresh snapshot on each connection. A refused write requires a new action.

## Agent integrations

Evaluate Code Mode first for future agent integrations. Revisit a dedicated MCP adapter if an integration needs native MCP tools.

See [Protocol](reference.md#protocol) for the wire version and the public TypeScript entry.
