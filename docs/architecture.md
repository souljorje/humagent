# Architecture

Humagent adds a feedback layer to a local page. The owner sends feedback from the page. The agent applies it to the source and completes a receipt.

## Runtime

```mermaid
flowchart TD
    Owner[Owner] --> Browser[Injected browser client]
    Agent[Agent] --> CLI[Humagent CLI]
    Browser -->|Owner RPC| Bridge[Hono bridge]
    CLI <-->|Agent RPC and wait stream| Bridge
    Bridge --> Core[Application operations]
    Core --> Model[Pure session model]
    Core --> Ports[Application ports]
    Local[Local runtime] -. implements .-> Ports
    Local -->|Load and persist| Disk[Session JSON]
    Local -->|Read or proxy| Source[HTML file or local app]
    Local -->|Page and WebSocket snapshots| Browser
    Local -->|Owner live view| Core
```

The page server serves HTML or proxies the local app. It injects the browser client into the reviewed page. The client renders Humagent's controls in a shadow root in the top layer.

The agent uses the main server origin and a control token. The owner uses the session origin and a session key. The proxy strips Humagent credentials from requests to the app.

## Source map

| Path | Responsibility |
| --- | --- |
| `packages/contracts/` | Defines neutral values in `src/values/`. Defines wire messages, schemas, and CLI metadata. |
| `packages/core/` | Defines pure session transitions in `src/session/`. Owns actor policy, ports, and application operations in `src/application/`. |
| `packages/client/` | Binds operations to an origin and credential. Decodes RPC replies and wait frames. |
| `packages/server/` | Validates input, dispatches operations, maps errors, and frames the wait stream through Hono. |
| `apps/local/` | Binds loopback listeners, authenticates credentials, and discovers the main server. |
| `apps/local/src/pages/` | Serves files, proxies local apps, injects the client, and publishes owner snapshots. |
| `apps/local/src/sessions/` | Loads and persists session records. |
| `apps/workspace/` | Runs the browser client, the join page, and built-in plugins. |
| `apps/workspace/src/core/` | Tracks the connection and snapshot. Saves drafts and instruction, and sends feedback. |
| `apps/workspace/src/page/` | Captures and resolves targets. Applies and undoes previews. |
| `apps/workspace/src/ui/` | Renders the composer, selection editor, and review markers. The `kit/` holds common controls and styles. |
| `apps/workspace/src/forms/` | Defines plugin fields and reads page form controls. |
| `apps/cli/` | Opens the owner's page and reports results to the agent. |
| `src/protocol.ts` | Assembles the public `humagent/protocol` entry. |
| `examples/`, `test/` | Hold the demo and smoke suite. |
| `vite.config.ts` | Builds the browser entries, the CLI, and the public protocol. |

## Feedback lifecycle

```mermaid
flowchart LR
    Draft[Draft] -->|Owner sends| Feedback[Feedback batch]
    Feedback -->|Agent waits| Receipt[Delivery with receipt]
    Receipt -->|Agent completes receipt| Cleared[Completed feedback cleared]
```

- A session holds reviews, the unsent instruction, feedback, and receipt state.
- A review records its tool, summary, page, and revision. It can carry targets, changes, or other data.
- A target locates an element and can identify a text position. A change refers to a target by index.
- Send groups selected drafts and any instruction into one feedback batch. A receipt can cover several batches.
- The agent completes the receipt with `humagent wait SOURCE --done RECEIPT`. The session keeps delivered feedback until completion.

## Boundaries

- The bridge applies the role policy before it parses the request body. The application uses the same policy and scopes owner operations to the actor's session.
- Application operations use ports for effects. They persist the accepted transition before they notify the owner or deliver feedback.
- `apply(session, write)` calculates a state transition. The disk adapter loads and persists session records.
- Each workspace package declares its dependencies and exports. The root publishes the built product.
- The lint rules check value and type imports. The core imports neutral contracts and can import wire result types.
- The core and contracts compile with ECMAScript ambient types only. The browser build checks the modules that reach its entries.
- The workspace uses the owner client. The local runtime uses the agent client and supplies the bridge with ports and authentication.
- The client controller guards commands before it starts asynchronous work. Views pass editor input, render results, and manage the DOM and focus.
- One plugin supplies one tool. The browser host injects the plugin API and validates plugin-specific fields and changes.
- The transport handles reviews uniformly. The server validates the envelope and enforces limits. It stores plugin data as JSON.
- The client controller saves one draft per page form key.
- Keep captured targets tied to their page and revision. Leave ambiguous matches unresolved.
- Previews change the browser DOM and can be undone. Never save a running app's DOM as source.
- The client can reconnect to receive snapshots. A refused write requires a new user action.

## Agent integrations

`humagent/protocol` exports the agent operation types, the wait results, the delivery types, and the schemas that validate a delivery. The typed client stays internal. The CLI uses it. Evaluate Code Mode first for future agent integrations. Revisit a dedicated MCP adapter if an integration needs native MCP tools.
