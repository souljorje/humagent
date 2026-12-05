# Glossary

This glossary is the source of truth for names in Humagent.
Use each term with this meaning in code, documents, the interface, and messages. Do not add a second name for a listed thing.
Change the glossary first when a name changes.

| Term | Meaning |
| --- | --- |
| human | The person who gives feedback on a page. Agent instructions call this person the user. |
| agent | The AI coding agent that receives the feedback and changes the source. |
| source | The HTML file or local app that the owner reviews. |
| artifact | The durable record for one HTML file and its folder or one local app origin. Its ID persists when its source changes. |
| source identity | The kind and value of a source. The store uses both to find its artifact. |
| source binding | The link between an artifact and its current source. Rebind changes the link. |
| source root | The folder from which the runtime shares an HTML source and its allowed assets. |
| artifact transition | A pure decision that returns the outcome of a write against an artifact. |
| artifact version | The number the store compares before saving a changed artifact. |
| artifact projection | A read-only view of artifact state for an owner or an agent. |
| runtime | The process that owns artifact state and serves the main and session origins. |
| identifier | Text that names a record, tool, or operation within its scope. |
| lock record | The record that identifies the process that holds the directory lock. |
| directory lock | The runtime's hold on its private data directory. Its lock prevents a second runtime from writing there. |
| runtime discovery | The use of `server.json` to find the runtime for a data directory. |
| agent client | The client that calls agent capabilities. |
| control client | The runtime module that discovers the main origin and connects the agent client. |
| standalone command | A CLI command that has no RPC capability. |
| runtime settings | Runtime options from the environment, including retention. |
| artifact store | The runtime component that reads and persists artifact records. |
| artifact file format | The versioned JSON structure of an artifact file. |
| page | The source as the browser shows it. |
| browser app | The private `@humagent/browser` package in `apps/browser/`. |
| owner | The human who opens the session, saves drafts, and sends feedback. |
| actor | The authenticated agent or the authenticated owner. An owner actor identifies the artifact that its session can access. |
| authorization | The decision that an actor can perform an operation in its scope. |
| capability | An RPC method in the owner or agent namespace. |
| RPC result | The value a capability returns on success. |
| rpc-client | The private `@humagent/rpc-client` package. It has separate agent and owner entries. |
| rpc-server | The private `@humagent/rpc-server` package. It has the RPC handler entry. |
| operation record | A durable entry that identifies an accepted Send, Confirm, or Reply and refers to its accepted detail. |
| operation replay | A repeat of Send, Confirm, or Reply with an operation ID in the artifact's records. |
| operation ID | The UUIDv7 that identifies one Send, Confirm, or Reply intent. |
| operation deadline | The last time the runtime can accept an operation ID. See the [feedback lifecycle](architecture.md#feedback-lifecycle). |
| application operation | A function that coordinates a use case through ports. |
| artifact commit | The application step that applies an artifact transition and saves the artifact if it changes. It notifies watchers after the save. |
| port | An interface that gives an application operation access to an effect. |
| client controller | The client code that executes owner actions and prevents conflicting commands. |
| toolbar | The tool controls inside the compact selection editor. |
| composer | The glass panel that shows agent activity, drafts, the instruction, the feedback mode, and Send. |
| session | The owner's authenticated access to an artifact. |
| watch | The channel that sends owner snapshots and page revision events. |
| watcher | An owner connection that receives watch messages. |
| listener | An open Wait request for an artifact. The runtime keeps one listener per artifact until it delivers a result or the request closes. |
| Listening | The agent activity when an open Wait request has no work to acquire. |
| Queued feedback | The agent activity when accepted reviews are queued for acquisition. The composer shows “Feedback queued”. |
| owner connection (`OwnerConnection`) | The browser client's state for watch, owner requests, and the latest snapshot. |
| session port | The TCP port of a session origin. The runtime saves the last port for each artifact. |
| feedback | The reviews the owner sends to the agent. |
| submission | The shared context and review IDs for feedback accepted by Send or by Confirm with the publish intent. |
| review | One piece of feedback, such as a comment, text edit, form answer, or instruction. A review has an ID within its artifact. An accepted draft keeps its review ID. |
| review capture | The tool, targets, review context, and related review reference that an interaction captures. |
| change | A proposed update to a review target. It can include the value before the update. |
| review context | The page and revision that a review describes, with its title and viewport when available. |
| page form | A form in the app's page that the app author marks with `data-humagent-form`. The owner's answers become one draft for each form key, with the tool ID `form`. |
| summary | The title and optional details that a tool supplies for a review. |
| comment | The human's text on one review. A review from the Comment tool has only this text. |
| tool | A core or plugin feature that creates review content. |
| guidance | The text that tells the agent how to read and apply the reviews of one tool. `humagent tools` prints it. |
| target | The page element that a review refers to. |
| draft | A saved review that the owner has yet to send. |
| draft-save queue | The client queue that orders saves for page forms and the instruction before Send. |
| instruction | The owner's text for a submission. Send accepts it as one review from the core Instruction tool. Its text applies to each other review in that submission. |
| review lifecycle | A review's state, conversation, and most recent acquiring agent claim. |
| review state label | The text the owner sees for a review's state. |
| agent claim | An agent's durable claim to process the reviews of one artifact. At most one agent claim is current for an artifact. Release ends it. Transfer replaces it. |
| acquisition | Assigning queued reviews to an agent claim under one receipt. |
| receipt | The record of one acquisition. It identifies the reviews one Wait delivered to the current agent claim. Its ID contains the artifact ID, claim ID, and receipt number. |
| release | End the current agent claim and make its unfinished processing work available for acquisition. |
| withdraw | Mark a Queued review Withdrawn before its first acquisition. |
| response | Text that the agent adds to a review. |
| requested action | A blocking response and whether the owner must act. |
| reply | The owner's answer to a human action requested on a Blocked review. It queues the same review. |
| clarification | The text the owner adds with a reply. |
| Needs attention | The owner must act on a Blocked review. |
| Waiting | A Blocked review needs an external dependency. |
| retention | The time between completion and expiry of a Completed review. |
| Browse mode | The default mode. Page controls act normally. A tool can open through its trigger. |
| Select mode | The mode in which a click on the page selects an element. Page clicks, presses, and releases do not reach the page. |
| selection | The ordered list of targets the owner selected. Each target can resolve to an element after the page changes. |
| marker | The numbered pin of a saved review on the page. |
| interaction | One use of a tool with captured targets and a revision. Its view can stay open after Confirm. |
| Preview | Show proposed changes temporarily on the page. |
| Confirm | Accept one interaction as a draft in Collect or as a submission in Live. |
| Confirm intent | The choice the client captures when the owner selects Confirm. The intent is to save a draft or to publish. |
| publish | The Confirm intent that accepts one interaction as a submission. |
| Send | Accept eligible drafts and any instruction in one submission. Send works in Collect and Live. |
| Cancel | Remove an interaction's temporary changes and restore the preceding confirmed preview. |
| Close | Dispose of a view and its resources. Saved drafts and submissions remain. |
| styled wrapper | The element that applies plugin styles to plugin-owned content. |
| feedback mode | The choice between Collect and Live for Confirm. |
| Collect | The default feedback mode. Confirm saves a draft. |
| Live | The feedback mode in which Confirm publishes one review. |
| revision | The version of the page's HTML. A review belongs to one revision. A stale review belongs to an older one. |
| plugin | A module that supplies a tool. |
| session key | The credential of one session. The join page saves it in local storage on the session origin. |
| control token | The credential of the agent's commands. |
| workspace package | A private package that defines the imports available to other packages in this repository. |
| shared package | Constants and pure helpers that use Web-standard APIs. |
| contracts | Schemas and inferred types for stored data and messages. The contracts also define capabilities. |
| `LIMIT_REACHED` | The error code when a write exceeds an artifact limit. |

## Review states

| Term | Meaning |
| --- | --- |
| final state | Completed, Failed, or Withdrawn. |
| Queued | The runtime can deliver the review in the next receipt. |
| Processing | The current agent claim holds the review in a receipt. |
| Blocked | The agent needs the human to act or an external dependency to finish. |
| Completed | The agent applied the review. |
| Failed | The agent could not apply the review. |
| Withdrawn | The owner removed the review from the queue before its first acquisition. |
