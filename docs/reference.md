# Reference

Commands, the page contract, and the feedback format. See the [glossary](GLOSSARY.md) for names.

## Commands

Use `humagent --help` for syntax and `--version` for the version. Use `--json` for JSON results. Piped results also use JSON. Errors use `{"error":{"code":"…","message":"…"}}`. Read `error.code` to identify the failure.

### Agent loop

```sh
humagent wait SOURCE
humagent wait ARTIFACT --attempt ATTEMPT
humagent wait ARTIFACT --done RECEIPT
humagent wait ARTIFACT --done RECEIPT --no-wait
```

`humagent SOURCE` is short for `humagent wait SOURCE`. Pass an HTML file, an HTTP localhost URL, or an artifact ID. The command prints the private URL and attempt ID on stderr. The result uses `artifact` for the artifact ID.

Use `--no-open` to open the URL yourself. Use `--no-wait` to open the page without a processing claim. Use `--network` when you first bind trusted HTML that needs external resources.

Wait without `--attempt` to claim a free artifact. Use `--attempt ATTEMPT` to resume the current attempt. Any other explicit ID returns `STALE_ATTEMPT`. Each wait takes up to 100 Queued items. When the queue is empty, an explicit wait can resume a Processing receipt. Check the receipt and review IDs before you repeat a consequential action.

`--done RECEIPT` reports **Completed** for the Processing items in that receipt acquisition. The command waits again with the receipt's attempt. Add `--no-wait` to exit after the report.

| Result | Action |
| --- | --- |
| `opened` | Use the private URL from the result. The command exited after opening the page with `--no-wait`. |
| `feedback` | Process the items and report their states. |
| `completed` | The command reported the receipt with `--done` and `--no-wait`. |
| `ended` | Stop waiting. An ended artifact can still have queued work. |
| `interrupted` | Check the current attempt before you resume. |

### Item processing

```sh
humagent report ARTIFACT --attempt ATTEMPT --receipt RECEIPT --review REVIEW --state completed
humagent respond ARTIFACT --attempt ATTEMPT --review REVIEW --response-text 'Checking the source.'
humagent report ARTIFACT --attempt ATTEMPT --receipt RECEIPT --review REVIEW --state blocked --action human --response-text 'Which wording?'
humagent report ARTIFACT --attempt ATTEMPT --receipt RECEIPT --instruction SUBMISSION --state failed --response-text 'Source unavailable.'
humagent report ARTIFACT --attempt ATTEMPT --review REVIEW --state completed
humagent release ARTIFACT --attempt ATTEMPT
humagent transfer ARTIFACT --from ATTEMPT --to NEW_ATTEMPT --home DATA_DIRECTORY
humagent query ARTIFACT --tool comment --state blocked --limit 10
```

Use either `--review REVIEW` or `--instruction SUBMISSION` for `respond` and `report`. Use the current attempt. `respond` appends a response to an item that this attempt acquired or to an item with an external block. It keeps the item's state.

A Blocked report requires `--response-text` and `--action human|external`. Human actions count under `progress.needsAttention`. External actions count under `progress.waiting`. Other reports accept optional response text.

A human reply requeues the item. Use `wait` to get its next receipt. For an external block, the current attempt can report by item ID without `--receipt`. The last example uses this exception.

A CLI wait conflict includes `artifact`, `attempt`, `unfinishedReceipts`, and `waiting` in the error. Follow the [agent skill](../skills/humagent/SKILL.md) for permission to transfer. Use `transferCommand` and then `waitCommand` from the error. Each command includes the data directory.

Release returns Processing items to Queued. Transfer moves Processing items to fresh receipts under the next attempt. Both invalidate the old receipts. The runtime advances a generation at each claim or transfer.

`query` returns up to 25 items by default. Set `--limit` to request up to 100. Pass the result's `next` as `--cursor` with the same filters. Use `--submission`, `--tool`, and `--state` to select work. Filter by `queued`, `processing`, `blocked`, `completed`, `failed`, or `withdrawn`. Each item includes its captured context, state, conversation, and any requested action. The conversation lists responses and clarifications in append order.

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
8. Open the **Blocked** result. Choose **Reply with review** to add a related correction. Save the correction and select **Send**.
9. Choose **Clear completed**. Run `clean ARTIFACT` with the same data directory to remove any remaining Failed or Withdrawn items.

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
humagent end ARTIFACT [--discard]
humagent clean [ARTIFACT]
humagent stop
humagent server --port N
```

`status` reports the runtime, protocol, artifacts, and counts for each item state. When the runtime is stopped, `status` reads artifacts from disk and leaves the runtime stopped. `rebind` changes the source and session key. Use `wait ARTIFACT --no-wait` to get the new private URL. Existing reviews keep their source and revision.

`end` marks the artifact ended and releases its waiting stream. Add `--discard` to remove drafts and the draft instruction. Accepted work remains. Run `wait ARTIFACT --no-wait` to reopen it for review. Run `wait ARTIFACT` to claim and process accepted work while it stays ended.

`clean` removes Completed, Failed, and Withdrawn items and empty ended artifacts. It keeps Queued, Processing, and Blocked items and active claims. `stop` keeps saved artifacts.

| Setting | Meaning |
| --- | --- |
| `--home PATH` | Data directory for this command |
| `HUMAGENT_HOME` | Default data directory, otherwise `~/.humagent` |
| `HUMAGENT_PORT` | Server port, or `0` for a free port |
| `HUMAGENT_COMPLETED_RETENTION_SECONDS` | Positive whole seconds with a representable deadline. Default 604800 (seven days). |

The runtime listens on loopback. After a restart, use the same data directory. Reopen the artifact with `wait ARTIFACT --no-wait`. Reopen a source to use its saved binding. App URLs with the same port share one binding across loopback names. The proxy uses the Host from the recorded binding.

The runtime reads the retention setting at startup. Autostart uses the environment of the command that starts the runtime. Changes take effect after restart and apply to later completions.

Each Completed item gets a fixed deadline from `report` or `wait --done`. Reads hide it at that deadline. Startup and periodic sweeps remove expired detail. Clear completed removes Completed items early.

Artifact files live under `artifacts/` and use format 12. The runtime refuses older formats and preserves those files. Old files under `sessions/` stay in place. Status lists the path and reason for each unreadable artifact under `errors`. A direct read asks you to move the file aside. Source lookup, clean, and sweep skip unreadable artifacts.

The runtime sweeps empty artifacts after at least three days without a durable write. An active view or waiting stream prevents this sweep. An artifact is empty when it has no drafts, draft instruction, retained submissions, or active processing attempt.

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

Protocol 8 uses oRPC 2 over Fetch. The CLI and owner client send POST requests to `/__humagent/rpc/<operation>` with `x-humagent-protocol: 8`.
The runtime refuses incompatible protocol versions. If only the package version differs, run `humagent stop` with the same data directory.
If the protocol differs, use a CLI with the server's protocol to stop it, or terminate the server process.
Owner review inputs omit `context.source`. The runtime captures the source and preserves that capture when the owner edits a draft.
The oRPC envelope carries the input or result in `json`. RPC requests have a 256 KiB body limit.
On an RPC error, `json` contains a stable `code` and a readable `message`.
Both wait conflict codes carry the replacement attempt ID in `data.replacement`. The CLI uses that ID to build the recovery commands.
The clients send each write once.

Use `errorBodySchema` and `ErrorBody` from `humagent/protocol` for JSON errors from non-RPC routes, such as page and open routes.
These errors contain `error` and `message` at the top level.

Wait streams events over server-sent events. When a page opens, wait yields `event: 'opened'` before it yields `event: 'result'`.
Every terminal result has a `status` field. After opening a page with `--no-wait`, the terminal result has `status: 'opened'`.
The stream sends a keepalive while it waits. Closing the stream releases the waiter and preserves the processing attempt.

The owner receives snapshots over the session WebSocket. The WebSocket uses subprotocol `humagent.v8`.
Sent reviews omit `local`, `confirmationId`, and `key`.

Import agent operation types, wait events, and delivery validators from `humagent/protocol`.
`AgentOutput<'wait'>` describes one wait event. The CLI prints the result as JSON when you use `--json`.
The typed connection clients are internal.

## Feedback format

**Send** and Live **Confirm** each accept one submission. A `feedback` result holds `artifact`, `source`, `attempt`, `receipt`, and `feedback[]`. Use `deliverySchema` to validate a delivery.

```json
{
  "id": "submission-id",
  "revision": "source-revision",
  "instruction": "Keep changes small.",
  "source": { "kind": "file", "value": "/path/page.html", "network": false },
  "page": "/path/page.html",
  "instructionItem": { "state": "processing", "conversation": [], "withdrawable": false },
  "reviews": [
    {
      "id": "review-1",
      "tool": "comment",
      "draftVersion": 1,
      "state": "processing",
      "conversation": [],
      "withdrawable": false,
      "targets": [
        { "id": "headline", "selector": "h1#headline", "text": "Old title", "point": { "x": 12, "y": 9 } },
        { "selector": "main:nth-of-type(1) > p:nth-of-type(2)", "text": "Intro text", "point": { "x": 40, "y": 8 } }
      ],
      "changes": [],
      "summary": { "title": "Comment", "items": [], "comment": "Make these match." },
      "context": { "page": "/path/page.html", "revision": "source-revision", "title": "Page", "source": { "kind": "file", "value": "/path/page.html", "network": false } }
    },
    {
      "id": "review-2",
      "tool": "text-edit",
      "draftVersion": 1,
      "state": "processing",
      "conversation": [],
      "withdrawable": false,
      "targets": [
        { "id": "headline", "selector": "h1#headline", "text": "Old title", "anchor": { "start": 0, "end": 9, "quote": "Old title", "prefix": "", "suffix": "" }, "point": { "x": 12, "y": 9 } }
      ],
      "changes": [
        { "id": "text", "type": "text", "target": 0, "value": "New title", "oldValue": "Old title", "order": 1 }
      ],
      "summary": { "title": "Text edit", "items": [{ "label": "Text", "value": "New title", "oldValue": "Old title" }] },
      "context": { "page": "/path/page.html", "revision": "source-revision", "title": "Page", "source": { "kind": "file", "value": "/path/page.html", "network": false } }
    }
  ]
}
```

The optional `instruction` applies to all reviews in the submission. Report the instruction by submission ID when the delivery includes `instructionItem`. A submission can contain only an instruction. If the attempt resumes a receipt, the delivery includes the receipt's remaining work.

| Review field | Meaning |
| --- | --- |
| `id` | The review ID |
| `draftVersion` | The version that acceptance captured |
| `tool` | The tool that made the review: `comment`, `text-edit`, or `form` |
| `targets` | The page elements of the review, in selection order. A form review has none. |
| `changes` | The proposed changes. Each change names its target by index in `targets`. `order` is the application order across the receipt. |
| `summary` | The title and items that the composer shows. `comment` is the human's text. |
| `context` | The captured source, page, revision, title, and viewport size |
| `data` | The tool data, such as form values. |
| `relatedTo` | The ID of an accepted review on the same page that this review answers or corrects. |

Run `humagent tools` for the meaning of each tool and how to apply its reviews.

The server checks the envelope and the limits only. It stores `data` as JSON and rejects unknown review fields.

## Limits

| Field | Limit |
| --- | --- |
| Drafts per artifact | 100 |
| Retained submissions per artifact | 2,000 |
| Items per receipt | 100 |
| Comment, instruction, response, and clarification | 4,000 characters each |
| Target text field and text edit | 50,000 characters each |

The RPC decoder and artifact reader reject `__proto__`, `constructor`, and `prototype` keys at every depth. The artifact limits are in `packages/shared/src/limits.ts`.

## Targets and revisions

A target holds an `id` when the element has an `id` or `data-humagent-id`. It also holds a `selector`, up to 4,000 characters of normalized `text`, and the click `point` relative to the element. A text target adds an `anchor` with the quote and its context.

Targets describe rendered content, not source lines. The page finds a target again with these rules:

1. Find one element by `id`, then one by `selector`. Its normalized text must equal `text`.
2. Otherwise, remove the position parts, such as `:nth-of-type()`, from the selector. Find one element with the same text.
3. For an HTML file, a draft of the current revision can also use positions to choose among elements with the same text. A local app's revision does not follow its DOM, so this rule does not apply to it.

A target whose element is gone, or whose text changed, is missing. The composer shows **Not found on this page**. Send skips that draft, and the draft stays pending. Humagent never moves a draft to a different element.

A hidden target is on the page, but the app hides it. The composer shows **Hidden**, or **Hidden by another draft** when a text preview covers it. A draft from another page of a local app shows **Other page**. Send delivers hidden drafts and drafts from other pages.

Local app review requires a browser with the Navigation API. The page address includes the fragment only for a hash route that starts with `#/` or `#!`. Other fragments, such as `#pricing`, stay on the same page.

Source revisions hash served HTML with SHA-256, excluding other assets. An HTTP revision follows the attached document, not nested frames, fragments, or status reads. File changes also trigger revision checks. After an HTML file changes, its page reloads once no unsaved input remains. See [refresh and recovery](usage.md#refresh-and-recovery).

## Status

| Status | Meaning |
| --- | --- |
| Pending | The runtime saved the draft. |
| Queued | The runtime accepted the submission. |
| Delivered | The agent acquired the work. |
| Completed | The agent applied the feedback. |
| Blocked | See [the glossary](GLOSSARY.md). |
| Failed | The agent could not apply the feedback. |
