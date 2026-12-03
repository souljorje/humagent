# Architecture

Humagent adds a feedback layer to a local page. The owner sends feedback from the page. The agent applies it to the source and completes a receipt.

## Runtime

```mermaid
flowchart TD
    Owner[Owner] --> Browser[Injected browser client]
    Agent[Agent] --> CLI[Humagent CLI]
    Browser -->|Owner RPC| Server[Local server]
    Server -->|Page and WebSocket snapshots| Browser
    CLI <-->|Agent RPC and wait stream| Server
    Source[HTML file or local app] -->|Read or proxy| Server
    Server -->|Session writes| Store[Session store]
    Store <-->|State transitions| Model[Pure session model]
    Store -->|Persist| Disk[Session JSON]
```

The page server serves HTML or proxies the local app. It injects the browser client into the reviewed page. The client renders Humagent's controls in a shadow root in the top layer.

The agent uses the main server origin and a control token. The owner uses the session origin and a session key. The proxy strips Humagent credentials from requests to the app.

## Source map

| Path | Responsibility |
| --- | --- |
| `src/cli/` | Starts or finds the server. Opens the owner's page and reports results to the agent. |
| `src/protocol/` | Defines operation schemas, roles, and CLI metadata. The typed client, server routes, and agent commands use this registry. `public.ts` is the public `humagent/protocol` entry. |
| `src/server/server.ts` | Starts the main listener for agent operations. |
| `src/server/bridge/` | Authorizes requests, validates RPC input, and runs the agent's `wait` stream. |
| `src/server/runtime.ts` | Coordinates page servers, waiting agents, and updates after writes. |
| `src/server/pages/` | Serves files, proxies local apps, injects the client, and publishes owner snapshots. |
| `src/server/app-url.ts` | Accepts only HTTP loopback addresses for local apps. Reads the app's source, entry path, and Host. |
| `src/server/sessions/` | Loads sessions. Applies writes through the session model and persists the result. |
| `src/session/` | Defines the session state, write rules, change order, and views for each role. |
| `src/client/start.ts` | Connects the browser session, page, forms, and controls. |
| `src/client/dom.ts`, `src/client/signal.ts` | Provide DOM helpers and reactive values for the client. |
| `src/client/core/` | Tracks the connection and latest snapshot. Queues form saves and manages draft choices, instruction saves, and Send. |
| `src/client/page/` | Captures and resolves targets. Applies and undoes previews in the reviewed page. |
| `src/client/ui/` | Renders the composer, the selection editor with its toolbar, and review markers. |
| `src/client/ui/kit/` | Provides reusable controls, tooltips, icons, and styles for the browser UI. |
| `src/client/forms/` | Defines fields for plugin panels. Binds page forms and reads their native controls. |
| `src/client/reviews.ts` | Validates new and saved reviews for the browser. Builds review summaries. |
| `src/plugin-api.ts`, `plugins/` | Define the plugin contract and the built-in Text Edit tool. |
| `src/client/comment.ts` | Defines the core Comment tool, which a click opens by default. No setting removes it. |
| `src/shared/` | Holds runtime-neutral limits, data helpers, errors, validation, marker positions, and the facts of the core tools. |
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

- `apply(session, write)` calculates a state transition. The server performs I/O and persists the accepted result. The model depends only on runtime-neutral shared code.
- One plugin supplies one tool. The browser host injects the plugin API and validates plugin-specific fields and changes.
- The transport handles reviews uniformly. The server validates the envelope and enforces limits. It stores plugin data as JSON.
- Native forms with `data-humagent-form` belong to the client core. The client saves one draft per form key.
- Keep captured targets tied to their page and revision. Leave ambiguous matches unresolved.
- Previews change the browser DOM and can be undone. Never save a running app's DOM as source.
- The client can reconnect to receive snapshots. A refused write requires a new user action.

## Agent integrations

`humagent/protocol` exports the agent operation types, the wait results, the delivery types, and the schemas that validate a delivery. The typed client stays internal. The CLI uses it. Evaluate Code Mode first for future agent integrations. Revisit a dedicated MCP adapter if an integration needs native MCP tools.
