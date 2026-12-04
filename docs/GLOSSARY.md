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
| source binding | The link between an artifact and its current source. Rebind changes this link. |
| artifact transition | A pure decision that returns the outcome of a write against an artifact. |
| artifact projection | A read-only view of artifact state for an owner or an agent. |
| runtime | The process that owns artifact state and serves the main and session origins. |
| runtime discovery | The use of `server.json` to find the runtime for a data directory. |
| control client | The runtime module that discovers the main origin and connects the agent client. |
| runtime settings | Runtime options from the environment, including retention. |
| artifact store | The runtime component that reads and persists artifact records. |
| artifact file format | The versioned JSON structure of an artifact file. |
| page | The source as the browser shows it. |
| browser app | The private `@humagent/browser` package in `apps/browser/`. |
| owner | The human who opens the session, saves drafts, and sends feedback. |
| actor | The authenticated agent or the authenticated owner. An owner actor identifies the artifact that its session can access. |
| authorization | The decision that an actor can perform an operation in its scope. |
| capability | An RPC method in the owner or agent namespace. |
| rpc-client | The private `@humagent/rpc-client` package. It has separate agent and owner entries. |
| rpc-server | The private `@humagent/rpc-server` package. It has the RPC handler entry. |
| operation record | A durable entry that identifies an accepted Send, Confirm, or Reply and refers to its accepted detail. |
| operation ID | The UUIDv7 that identifies one Send, Confirm, or Reply intent. |
| operation deadline | The last time the runtime can accept an operation ID. See the [feedback lifecycle](architecture.md#feedback-lifecycle). |
| application operation | A function that coordinates a use case through ports. |
| artifact commit | The application step that applies a transition and saves the artifact if it changes. |
| port | An interface that gives an application operation access to an effect. |
| client controller | The client code that executes owner actions and prevents conflicting commands. |
| toolbar | The tool controls inside the compact selection editor. |
| composer | The glass panel that shows agent activity, pending drafts, the instruction, the feedback mode, and Send. |
| session | The owner's authenticated access to an artifact. |
| watch | The channel that sends owner snapshots and page revision events. |
| owner connection (`OwnerConnection`) | The browser client's state for watch, owner requests, and the latest snapshot. |
| session port | The TCP port of a session origin. The runtime saves the last port for each artifact. |
| feedback | The reviews and instruction the owner sends to the agent. |
| submission | The shared context and item IDs for feedback accepted by Send or by Confirm in Live. |
| review | One piece of feedback, such as a comment, a text edit, or form values. |
| change | A proposed update to a review target. It can include the value before the update. |
| review context | The page and revision that a review describes, with its title and viewport when available. |
| page form | A form in the app's page that the app author marks with `data-humagent-form`. The owner's answers become one draft for each form key, with the tool ID `form`. |
| summary | The title and optional details a plugin shows for a draft. |
| comment | The human's text on one review. A review from the Comment tool has only this text. |
| tool | A control the owner activates to make a review. A plugin supplies the tool. |
| guidance | The text that tells the agent how to read and apply the reviews of one tool. `humagent tools` prints it. |
| target | The page element that a review refers to. |
| draft | A saved review that the owner has not sent. |
| draft-save queue | The client queue that orders saves for page forms and the instruction before Send. |
| instruction | The human's text for the whole feedback. |
| processing attempt | A durable claim to process one artifact. Only the current attempt ID can resume the claim. |
| receipt | The exact work delivered to one processing attempt. Its ID contains the artifact ID, attempt ID, and receipt number. |
| item | One accepted review or instruction. Each item has its own ID within the artifact. A review keeps its draft ID. |
| item state label | The text the owner sees for an item's state. |
| Queued | The runtime can deliver the item in the next receipt. |
| Processing | The current attempt holds the item in a receipt. |
| Blocked | The agent needs the human to act or an external dependency to finish. |
| Completed | The agent applied the feedback. |
| Failed | The agent could not apply the feedback. |
| Withdrawn | The owner removed the item from the queue before its first acquisition. |
| withdraw | Mark a Queued item Withdrawn before any receipt acquires it. |
| response | Text that the agent adds to an item. |
| requested action | A blocking response and whether the human must act. |
| reply | Answer a human requested action and queue the same item. |
| clarification | The text the owner adds with a reply. |
| Needs attention | A Blocked item needs the human to act. |
| Waiting | A Blocked item needs an external dependency. |
| retention | The time between completion and expiry of a Completed item. |
| Browse mode | The default mode. Page controls act normally. A tool can open through its trigger. |
| Select mode | The mode in which a click on the page selects an element. Page clicks, presses, and releases do not reach the page. |
| selection | The ordered list of targets the owner selected. Each target can resolve to an element after the page changes. |
| marker | The numbered pin of a saved review on the page. |
| interaction | One use of a tool with captured targets and a revision. Its view can stay open after Confirm. |
| Preview | Show proposed changes temporarily on the page. |
| Confirm | Accept one interaction as a draft in Collect or as a submission in Live. |
| Confirm intent | The choice captured when the owner confirms. The request saves a draft or publishes a review. |
| Cancel | Remove an interaction's temporary changes and restore the preceding confirmed preview. |
| Close | Dispose of a view and its resources. Saved drafts and submissions remain. |
| styled wrapper | The element that applies plugin styles to plugin-owned content. |
| feedback mode | The choice between Collect and Live for Confirm. |
| Collect | The default feedback mode. Confirm saves a draft. Send publishes eligible drafts and the instruction. |
| Live | The feedback mode in which Confirm publishes one review. Send still publishes page form drafts and the instruction. |
| revision | The version of the page's HTML. A review belongs to one revision. A stale review belongs to an older one. |
| plugin | A module that supplies a tool. |
| session key | The credential of one session. The join page saves it in local storage on the session origin. |
| control token | The credential of the agent's commands. |
| workspace package | A private package that defines the imports available to other packages in this repository. |
| shared package | Constants and pure helpers that use Web-standard APIs. |
| contracts | Schemas and inferred types for stored data and messages. The contracts also define capabilities. |
| `LIMIT_REACHED` | The error code when a write exceeds an artifact limit. |
