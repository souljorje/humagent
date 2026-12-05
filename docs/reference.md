# Reference

Commands, the page contract, and the feedback format. See the [glossary](GLOSSARY.md) for names.

## Commands

Use `humagent --help` for syntax and `--version` for the version. Use `--json` for JSON results. Piped results also use JSON. Errors use `{"error":{"code":"…","message":"…"}}`. Read `error.code` to identify the failure.

### Agent loop

```sh
humagent wait SOURCE
humagent wait ARTIFACT --claim CLAIM
humagent wait ARTIFACT --done RECEIPT
humagent wait ARTIFACT --done RECEIPT --no-wait
```

`humagent SOURCE` is short for `humagent wait SOURCE`. Pass an HTML file, an HTTP localhost URL, or an artifact ID. The command prints the private URL and claim ID on stderr. The result uses `artifact` for the artifact ID.

When you pass an app URL, Wait opens its path, query, and fragment. The same rule applies to an existing source binding.

Use `--no-open` to open the URL yourself. Use `--no-wait` to open the page without an agent claim. Use `--network` when you first bind trusted HTML that needs external resources.

Wait without `--claim` when the artifact is free. Use `--claim CLAIM` to resume the current claim. Any other explicit ID returns `STALE_CLAIM`. Each Wait acquires up to 100 Queued reviews. When the queue is empty, an explicit Wait can resume a Processing receipt. Check the receipt and review IDs before you repeat a consequential action.

`--done RECEIPT` reports **Completed** for the Processing reviews in that receipt acquisition. The command waits again with the receipt's claim. Add `--no-wait` to exit after the report.

| Result | Action |
| --- | --- |
| `opened` | Use the private URL from the result. The command exited after opening the page with `--no-wait`. |
| `feedback` | Process the reviews and report their states. |
| `completed` | The command reported the receipt with `--done` and `--no-wait`. |
| `interrupted` | Check the current claim before you resume. |

### Review processing

```sh
humagent report ARTIFACT --claim CLAIM --receipt RECEIPT --review REVIEW --state completed
humagent respond ARTIFACT --claim CLAIM --review REVIEW --response-text 'Checking the source.'
humagent report ARTIFACT --claim CLAIM --receipt RECEIPT --review REVIEW --state blocked --action human --response-text 'Which wording?'
humagent report ARTIFACT --claim CLAIM --receipt RECEIPT --review INSTRUCTION_REVIEW --state failed --response-text 'Source unavailable.'
humagent report ARTIFACT --claim CLAIM --review REVIEW --state completed
humagent release ARTIFACT --claim CLAIM
humagent transfer ARTIFACT --from CLAIM --to REPLACEMENT --home DATA_DIRECTORY
humagent query ARTIFACT --tool comment --state blocked --limit 10
```

Use `--review ID` and the current claim for `respond` and `report`. Use the same flag for an instruction review. `respond` appends a response to a review acquired by the current claim or to a review with an external block. It keeps the review's state.

A Blocked report requires `--response-text` and `--action human|external`. Human actions count under `progress.needsAttention`. External actions count under `progress.waiting`. Other reports accept optional response text.

A human reply requeues the review. Use `wait` to get its next receipt. For an external block, the current claim can report by review ID without `--receipt`. The last example uses this exception.

A CLI Wait conflict includes `artifact`, `claim`, `unfinishedReceipts`, and `listening` in the error. Follow the [agent skill](../skills/humagent/SKILL.md) for permission to transfer. Use `transferCommand` and then `waitCommand` from the error. Each command includes the data directory.

Release returns Processing reviews to Queued. Transfer moves Processing reviews to fresh receipts under the next claim. Both invalidate the old receipts. The runtime advances a generation at each claim or transfer.

| Command | Result fields |
| --- | --- |
| `report`, `respond` | `review`, `state`, and `progress`. The state uses the same shape as in delivery and Query. |
| `release` | `claim` is `null`, and `progress` gives the current counts. |
| `transfer` | `claim` is the replacement claim ID, and `progress` gives the current counts. |
| `rebind` | `source` gives the canonical `kind` and `value`, and `progress` gives the current counts. |

Use Status to read the artifact summary. Use Query to read review detail.

`query` returns up to 25 reviews by default. Set `--limit` to request up to 100. Use `--submission`, `--tool`, and `--state` to select work. Filter by `queued`, `processing`, `blocked`, `completed`, `failed`, or `withdrawn`. Query uses the same review and submission shapes as delivery. See [Feedback format](#feedback-format).

When more reviews match, `next` identifies the last returned review. Pass `next` as `--cursor`. Use the same filters. Query resumes after that review in stored order and applies the filters again. If the runtime removes that review, Query returns `INVALID_INPUT` (HTTP 400). Start the query again without a cursor.

### Demo

```sh
humagent demo --home .local/demo
humagent stop --home .local/demo
humagent wait ARTIFACT --home .local/demo --no-open
```

1. Open **Give feedback**. Save a Comment on one heading.
2. Double-click a different heading. Save a text edit.
3. Enter an **Instruction**. Select **Send**. Close the tab.
4. Stop the runtime with the second command. Run the third command with the demo's artifact ID.
5. Use the delivery's receipt and review IDs with `report`. Report **Completed** for the Comment. Report **Blocked** for the text edit with `--action human --response-text 'Which wording should I use?'`.
6. Report the instruction with `--done RECEIPT --no-wait`. Use the same data directory.
7. Run the demo command again. Open **Give feedback** and inspect **Outcomes**.
8. Open the **Blocked** result. Choose **Reply** and confirm your clarification. Resume the wait with the same claim.
9. Choose **Clear completed**. Run `clean ARTIFACT` with the same data directory to remove any remaining Failed or Withdrawn reviews.

The demo preserves existing files under `demos/VERSION` in the data directory.

### Tools

```sh
humagent tools --json
```

`tools` lists each enabled tool with its `id`, `label`, and `guidance`. The guidance tells the agent how to read and apply the reviews of that tool. The command needs no server and no source.

### Agent skill

```sh
npx skills add souljorje/humagent
```

Update it with `npx skills update humagent`.

### Server and storage

```sh
humagent status [ARTIFACT]
humagent rebind ARTIFACT --source NEW_SOURCE
humagent clean [ARTIFACT]
humagent stop
humagent server --port N
```

`status` returns `{ artifacts, errors }` in machine output and RPC results. With an artifact ID, a successful result contains one entry in `artifacts` and an empty `errors` list. Without an ID, terminal output also shows the runtime and protocol summary. When the runtime is stopped, `status` reads artifacts from disk and leaves the runtime stopped.

`rebind` changes the source and session key. Use `wait ARTIFACT --no-wait` to get the new private URL. Existing reviews keep their source and revision.

`clean` removes Completed, Failed, and Withdrawn reviews. The `removed` count reports how many reviews it removed. `stop` keeps saved artifacts.

| Setting | Meaning |
| --- | --- |
| `--home PATH` | Data directory for this command |
| `HUMAGENT_HOME` | Default data directory, otherwise `~/.humagent` |
| `HUMAGENT_PORT` | Server port, or `0` for a free port |
| `HUMAGENT_COMPLETED_RETENTION_SECONDS` | Positive whole seconds with a representable deadline. Default 604800 (seven days). |

The runtime listens on loopback. After a restart, use the same data directory. Reopen the artifact with `wait ARTIFACT --no-wait`. Reopen a source to use its saved binding.

For app URLs, the source identity is the origin root with `localhost` as the host name. App URLs with the same port share one binding across loopback names, paths, queries, and fragments. Rebind stores the normalized origin root of the new app URL. The proxy uses the Host from the recorded binding.

The runtime reads the retention setting at startup. Autostart uses the environment of the command that starts the runtime. Changes take effect after restart and apply to later completions.

Each Completed review gets a fixed deadline from `report` or `wait --done`. Reads hide it at that deadline. Startup and periodic maintenance remove expired detail. Clear completed removes Completed reviews early.

The runtime stores artifact files under `artifacts/` in format 18. The runtime refuses older formats and preserves those files. Status lists the path and reason for each unreadable artifact under `errors`. A direct read asks you to move the file aside. Source lookup, clean, and maintenance skip unreadable artifacts.

Retention and cleanup preserve the artifact record, its session port, and current processing ownership. They keep operation records through the [operation deadline](architecture.md#feedback-lifecycle). See [artifact identity](architecture.md#artifact).

## Page contract

Humagent injects its client into supported local HTML and HTTP localhost apps. Comments and text edits need no integration.

### Forms

```html
<form
  aria-label="Launch plan"
  data-humagent-form="plan"
  data-humagent-form-comment="Revise the plan. Do not execute it."
>
  <label>Approach
    <select name="approach">
      <option value="pilot">Pilot first</option>
      <option value="platform">Platform first</option>
    </select>
  </label>
  <button type="submit">Add choices</button>
</form>
```

| Attribute | Purpose |
| --- | --- |
| `data-humagent-form` | Make the form one draft with named values. The value is the draft key. |
| `data-humagent-form-comment` | Add the form draft's comment |
| `data-humagent-id` | Give any element a stable target ID for comments and text edits |

Each plugin owns the attribute `data-humagent-<tool>`, where `<tool>` is its tool ID. Attributes that start with that name belong to the plugin.

A page form owns one draft. Each change saves it. The submit button saves the form unchanged and does not submit it to the page. Page forms do not send feedback.

Send delivers the values that the form shows. Send waits for a form save in progress. A reload refills the form from its draft. Deleting that draft in the composer resets the form to its HTML defaults. After a source revision change, the next form change replaces the stale draft.

The `data-humagent-form` value is the draft key. Give each page form a stable and unique value. The form draft has no target and no marker.

The composer shows readable text. The title comes from `aria-label` or `aria-labelledby`, otherwise from `data-humagent-form`. Each field shows its label or fieldset legend and the visible text of its answer. The agent receives the same text in `summary`, and the field names and values in `data`.

| Control | Value |
| --- | --- |
| Single checkbox | Boolean |
| Checkbox group or repeated name | Array |
| Radio group | Selected value or `null` |
| Multiple selection | Array |
| Other named controls | String, including number and range inputs |

The client excludes disabled controls and file, password, hidden, submit, reset, and button inputs. It rejects unsafe field names. Restoration and reset emit an input event for page scripts.

## Protocol

Protocol 16 uses oRPC 2 over Fetch. The CLI sends POST requests to `/__humagent/rpc/agent/<operation>`. The owner client uses `/__humagent/rpc/owner/<operation>`. Both send `x-humagent-protocol: 16`.
The runtime refuses incompatible protocol versions. If only the package version differs, run `humagent stop` with the same data directory.
If the protocol differs, use a CLI with the server's protocol to stop it, or terminate the server process.
Owner review inputs omit `context.source`. The runtime captures the source and preserves that capture when the owner edits a draft.
The oRPC envelope carries the input or result in `json`. RPC requests have a 256 KiB body limit.
The runtime checks access and the protocol version before it decodes the body of a matched request.
On an RPC error, `json` contains `defined`, `code`, and `message`, with optional `data`.
Each capability [declares its errors](architecture.md#feedback-lifecycle). A declared error keeps its HTTP status, message, and data.
Request shape validation returns `INVALID_INPUT` (HTTP 400). An undeclared failure returns `ERROR` (HTTP 500) with the message `Request failed`.
Both Wait conflict codes return HTTP 409 and carry the replacement claim ID in `data.replacement`. The CLI uses that ID to build the recovery commands.
An instruction save with a stale version returns `STALE_INSTRUCTION` (HTTP 409).
The clients send each write once. Send, Confirm, and Reply use the [operation deadline](architecture.md#feedback-lifecycle).

Use `cliErrorSchema` and `CliError` from `humagent/protocol` to read CLI JSON errors. The `error` object contains `code`, `message`, and any additional fields, including recovery commands.
Page and open route errors contain string fields named `error` and `message` at the top level.

Wait streams events over server-sent events. When a page opens, wait yields `event: 'opened'` before it yields `event: 'result'`.
Every terminal result has a `status` field. After opening a page with `--no-wait`, the terminal result has `status: 'opened'`.
After the first event, an error arrives in an SSE error frame with the same error envelope. The HTTP status stays 200.
The stream sends a keepalive while it waits. Closing the stream removes the listener and preserves the agent claim.

Watch uses the session WebSocket at `/__humagent/watch` with subprotocol `humagent.v16`.
Watch and View expose drafts in `artifact.drafts` and accepted work in `artifact.reviews`.
Status exposes accepted submission summaries in `artifacts[].submissions`.
Report, Respond, Reply, and Withdraw take the ID in `review`. Transfer takes the current ID in `claim` and the replacement in `to`. The Transfer CLI uses `--from` and `--to`.

The owner capability `findConfirmation` returns the reference for an accepted Live Confirm. See [Feedback lifecycle](architecture.md#feedback-lifecycle) for result and deadline rules.

Import agent operation types, wait events, and delivery validators from `humagent/protocol`.
`AgentReview` describes each accepted review. `ReviewState` names its state. `AgentClaimConflict` describes the data for a Wait conflict.
`AgentOutput<'wait'>` describes one wait event. The CLI prints the result as JSON when you use `--json`.
The typed connection clients are internal.

## Feedback format

**Send** and Live **Confirm** each accept one submission. A `feedback` result holds `artifact`, `source`, `claim`, `receipt`, `reviews`, and `submissions`. Use `deliverySchema` to validate a delivery.

```json
{
  "status": "feedback",
  "artifact": "artifact-id",
  "source": { "kind": "file", "value": "/path/page.html" },
  "claim": "1-claim-id",
  "receipt": "artifact-id:1-claim-id:1",
  "submissions": [
    {
      "id": "019a236a-c000-7000-8000-000000000000",
      "page": "/path/page.html",
      "revision": "source-revision",
      "source": { "kind": "file", "value": "/path/page.html", "network": false }
    }
  ],
  "reviews": [
    {
      "id": "instruction-id",
      "submission": "019a236a-c000-7000-8000-000000000000",
      "draftVersion": 1,
      "content": {
        "tool": "instruction",
        "targets": [],
        "changes": [],
        "summary": { "title": "Instruction", "items": [], "comment": "Keep changes small." },
        "context": {
          "page": "/path/page.html",
          "revision": "source-revision",
          "source": { "kind": "file", "value": "/path/page.html", "network": false }
        }
      },
      "state": { "kind": "processing" },
      "conversation": []
    },
    {
      "id": "review-id",
      "submission": "019a236a-c000-7000-8000-000000000000",
      "draftVersion": 1,
      "content": {
        "tool": "text-edit",
        "targets": [
          { "id": "headline", "selector": "h1#headline", "text": "Old title" }
        ],
        "changes": [
          { "id": "text", "type": "text", "target": 0, "value": "New title", "oldValue": "Old title", "order": 1 }
        ],
        "summary": { "title": "Text edit", "items": [], "comment": "Use the new title." },
        "context": {
          "page": "/path/page.html",
          "revision": "source-revision",
          "source": { "kind": "file", "value": "/path/page.html", "network": false }
        }
      },
      "state": { "kind": "processing" },
      "conversation": []
    }
  ]
}
```

Each review has its own `id`. Match `review.submission` to the submission's `id`. A submission can contain an instruction alone.

Read `content.summary.comment` on the `instruction` review. Apply it to the other reviews in its submission. If the applicable instruction is outside the result's `reviews`, read the submission's `instruction`. A Withdrawn instruction omits `summary.comment` and supplies no context. On resume, Wait delivers the remaining reviews of a receipt.

Read `state.kind` for the review state. Blocked state includes `block` and `humanRequired`. The conversation lists responses and clarifications in append order.

Owner reviews include `withdrawable` and any review `marker`. Owner View, Watch, and agent Status summaries list the submission's `reviewIds`.

| Review field | Meaning |
| --- | --- |
| `draftVersion` | The version that acceptance captured |
| `content.tool` | The tool that made the review |
| `content.targets` | The page elements of the review, in selection order. Form and instruction reviews have none. |
| `content.changes` | The proposed changes. Each change names its target by index in `targets`. `order` gives the application order. |
| `content.summary` | The title and values that the composer shows. `comment` is the human's text. |
| `content.context` | The captured source, page, revision, title, and viewport size |
| `content.data` | The tool data, such as form values |
| `content.relatedTo` | The ID of an accepted review on the same page that this review answers or corrects |

Run `humagent tools` for the meaning of each tool and how to apply its reviews.

The server checks the envelope and the limits only. It stores `data` as JSON and rejects unknown review fields.

## Limits

| Field | Limit |
| --- | --- |
| Drafts per artifact | 100 |
| Retained submissions per artifact | 2,000 |
| Reviews per receipt | 100 |
| Comment, instruction, response, and clarification | 4,000 characters each |
| Target text field and text edit | 50,000 characters each |

The RPC decoder and artifact reader reject `__proto__`, `constructor`, and `prototype` keys at every depth. The artifact limits are in `packages/shared/src/limits.ts`.

## Targets and revisions

A target holds an `id` when the element has an `id` or `data-humagent-id`. It also holds a `selector`, up to 4,000 characters of normalized `text`, and the click `point` relative to the element. A text target adds an `anchor` with the quote and its context.

Targets describe rendered content, not source lines. The page finds a target again with these rules:

1. Find one element by `id`, then one by `selector`. Its normalized text must equal `text`.
2. Otherwise, remove the position parts, such as `:nth-of-type()`, from the selector. Find one element with the same text.
3. For an HTML file, a draft of the current revision can also use positions to choose among elements with the same text. A local app's revision does not follow its DOM, so this rule does not apply to it.

A target whose element is gone, or whose text changed, is missing. The composer shows **Not found on this page**. Send skips that draft. Humagent never moves a draft to a different element.

A hidden target is on the page, but the app hides it. The composer shows **Hidden**, or **Hidden by another draft** when a text preview covers it. A draft from another page of a local app shows **Other page**. Send delivers hidden drafts and drafts from other pages.

Local app review requires a browser with the Navigation API. The page address includes the fragment only for a hash route that starts with `#/` or `#!`. Other fragments, such as `#pricing`, stay on the same page.

Source revisions hash served HTML with SHA-256, excluding other assets. An HTTP revision follows the attached document, not nested frames, fragments, or status reads. File changes also trigger revision checks. After an HTML file changes, its page reloads once no unsaved input remains. See [refresh and recovery](usage.md#refresh-and-recovery).

## Status

See the [review state rows in the glossary](GLOSSARY.md#review-states).
