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
| `src/cli/` | Uses the typed client and local runtime entry points. Opens the owner's page and reports results to the agent. |
| `src/protocol/contracts.ts`, `operations.ts`, `schemas.ts`, `http.ts` | Define the wire values, operation schemas, CLI metadata, and wait frame encoding. |
| `src/protocol/client.ts`, `client-http.ts` | Bind operations to an origin and credential. Read RPC replies and wait frames. |
| `src/protocol/public.ts` | Defines the public `humagent/protocol` entry. |
| `src/server/bridge/` | Authenticates requests through the runtime. Validates input, dispatches operations, maps errors, and frames the wait stream. |
| `src/application/` | Owns the actor policy, operations, and ports. Selects sessions and coordinates writes, delivery, and notifications. |
| `src/session/` | Defines state, transitions, change order, and projections for each role. |
| `src/server/server.ts`, `runtime.ts` | Connect the bridge to local adapters. Manage page servers, presence, waiters, and shutdown. |
| `src/server/listener.ts`, `auth.ts`, `response.ts` | Bind loopback listeners, compare credentials, and write native HTTP error responses. |
| `src/server/pages/` | Serves files, proxies local apps, injects the client, and publishes owner snapshots over WebSockets. |
| `src/server/app-url.ts` | Accepts HTTP loopback addresses for local apps. Reads the app's source, entry path, and Host. |
| `src/server/sessions/` | Loads and persists session records. |
| `src/server/client.ts` | Discovers the local server and binds the typed agent client. |
| `src/client/start.ts` | Connects the browser session, page, forms, and controls. |
| `src/client/dom.ts`, `src/client/signal.ts` | Provide DOM helpers and reactive values for the client. |
| `src/client/core/` | Tracks the connection and snapshot. Saves and removes drafts, queues form saves, saves the instruction, and sends feedback. |
| `src/client/page/` | Captures and resolves targets. Applies and undoes previews in the reviewed page. |
| `src/client/ui/` | Renders the composer, the selection editor with its toolbar, and review markers. |
| `src/client/ui/kit/` | Provides reusable controls, tooltips, icons, and styles for the browser UI. |
| `src/client/forms/` | Defines fields for plugin panels. Reads and resets native controls and shows page form status. |
| `src/client/reviews.ts` | Validates new and saved reviews for the browser. Builds review summaries. |
| `src/plugin-api.ts`, `plugins/` | Define the plugin contract and the built-in Text Edit tool. |
| `src/client/comment.ts` | Defines the core Comment tool, which a click opens by default. No setting removes it. |
| `src/shared/` | Holds shared reviews, snapshots, limits, data helpers, errors, marker positions, and tool metadata. |
| `src/examples/`, `test/` | Hold the demo and tests. |
| `vite.config.ts` | Builds the browser and Node bundles and the public declarations. |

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
- The import rules in `.oxlintrc.json` apply to value and type imports. The model can import runtime-neutral shared modules. The application can also import the model.
- The client controller guards commands before it starts asynchronous work. Views pass editor input, render results, and manage the DOM and focus.
- One plugin supplies one tool. The browser host injects the plugin API and validates plugin-specific fields and changes.
- The transport handles reviews uniformly. The server validates the envelope and enforces limits. It stores plugin data as JSON.
- The client controller saves one draft per page form key.
- Keep captured targets tied to their page and revision. Leave ambiguous matches unresolved.
- Previews change the browser DOM and can be undone. Never save a running app's DOM as source.
- The client can reconnect to receive snapshots. A refused write requires a new user action.

## Agent integrations

`humagent/protocol` exports the agent operation types, the wait results, the delivery types, and the schemas that validate a delivery. The typed client stays internal. The CLI uses it. Evaluate Code Mode first for future agent integrations. Revisit a dedicated MCP adapter if an integration needs native MCP tools.
