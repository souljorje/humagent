# Reference

Commands, the page contract, and the feedback format. See the [glossary](GLOSSARY.md) for names.

## Commands

Use `humagent --help` for syntax and `--version` for the version. Use `--json` for JSON results. Piped results also use JSON.

### Agent loop

```sh
humagent ./page.html
humagent http://127.0.0.1:3000/path
# Apply and check the feedback.
humagent ./page.html --done RECEIPT
```

`humagent SOURCE` is short for `humagent wait SOURCE`. It opens the source, or reuses its session, and waits for feedback. The first call opens the browser. It prints the private URL on the error stream. The result adds the session ID to the feedback.

`--done RECEIPT` completes that receipt, then waits again. Repeat this command until the session ends.

For a local app, `source` and `context.page` use `localhost` for each loopback name. `localhost`, `127.0.0.1`, and `[::1]` with the same port open one session.

Keep the page and its assets in one directory. Humagent serves supported files from that directory. See [network restrictions](../SECURITY.md#network).

Use `--no-open` to open the URL yourself. Use `--no-wait` to exit after the command opens the page or completes the receipt. Use `--network` when an HTML file loads external resources.

### Demo

```sh
humagent demo
```

The demo opens an editable page under `demos/VERSION` in the data directory. It preserves existing files.

### Agent skill

```sh
npx skills add souljorje/humagent
```

Update it with `npx skills update humagent`.

### Results

Each **Send** action delivers one feedback. The command blocks until the human sends feedback or ends the session. It has no time limit.

| Result | Action |
| --- | --- |
| `feedback` | Apply authorized changes. Then run the command with `--done RECEIPT`. |
| `ended` | Stop waiting. Reopen only on request. |
| `interrupted` | The server stopped. The command starts it again, so run it only when the work continues. |

Delivered feedback shows **Agent working** in the composer. The status stays until the agent completes the receipt. Feedback stays unfinished until completion. The next wait returns it again with a new receipt. Check feedback IDs before you repeat consequential actions.

Agent harnesses can stop long commands. If the command stops before a result, run it again. Unfinished feedback stays queued. Use background waiting only when the harness resumes the agent on completion.

### Server and storage

```sh
humagent status [SESSION]
humagent end SESSION [--discard]
humagent clean
humagent stop
humagent server --port N
```

`status` reports the runtime, package files, server, and sessions. `status SESSION` reports one session. It never starts a stopped server. `end` ends a session. It refuses while drafts are pending. Add `--discard` to remove them. Unfinished sent feedback stays for the agent. `clean` removes ended sessions. `stop` retains saved sessions.

| Setting | Meaning |
| --- | --- |
| `--home PATH` | Data directory for this command |
| `HUMAGENT_HOME` | Default data directory, otherwise `~/.humagent` |
| `HUMAGENT_PORT` | Server port, or `0` for a free port |

The server selects a free loopback port at each start unless `--port` or `HUMAGENT_PORT` sets one. After a restart, run `humagent SOURCE` again. It reuses the saved session and prints the new URL. Use the same data directory across commands. Each session file under `sessions/` keeps drafts and feedback. Humagent does not read session files from earlier versions.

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

## Feedback format

Each **Send** delivers one feedback. A `feedback` result holds `session`, `source`, `receipt`, and `feedback[]`. TypeScript code can import the types and `deliverySchema` from `humagent/protocol`.

```json
{
  "id": "feedback-id",
  "revision": "source-revision",
  "instruction": "Keep changes small.",
  "deliveries": 1,
  "reviews": [
    {
      "id": "review-1",
      "tool": "comment",
      "targets": [
        { "id": "headline", "selector": "h1#headline", "text": "Old title", "point": { "x": 12, "y": 9 } },
        { "selector": "main:nth-of-type(1) > p:nth-of-type(2)", "text": "Intro text", "point": { "x": 40, "y": 8 } }
      ],
      "changes": [],
      "summary": { "title": "Comment", "items": [], "comment": "Make these match." },
      "context": { "page": "/path/page.html", "revision": "source-revision", "title": "Page" }
    },
    {
      "id": "review-2",
      "tool": "text-edit",
      "targets": [
        { "id": "headline", "selector": "h1#headline", "text": "Old title", "anchor": { "start": 0, "end": 9, "quote": "Old title", "prefix": "", "suffix": "" }, "point": { "x": 12, "y": 9 } }
      ],
      "changes": [
        { "id": "text", "type": "text", "target": 0, "value": "New title", "oldValue": "Old title", "order": 1 }
      ],
      "summary": { "title": "Text edit", "items": [{ "label": "Text", "value": "New title", "oldValue": "Old title" }] },
      "context": { "page": "/path/page.html", "revision": "source-revision", "title": "Page" }
    }
  ]
}
```

`instruction` is optional and applies to the whole feedback. `deliveries` counts how often the agent received the feedback. A value above 1 means a redelivery. A feedback can contain only an instruction. An empty feedback is invalid.

| Review field | Meaning |
| --- | --- |
| `id` | The review ID |
| `tool` | The tool that made the review: `comment`, `text-edit`, or `form` |
| `targets` | The page elements of the review, in selection order. A form review has none. |
| `changes` | The proposed changes. Each change names its target by index in `targets`. `order` is the application order across the receipt. |
| `summary` | The title and items that the composer shows. `comment` is the human's text. |
| `context` | The page, its revision and title, and the viewport size |
| `data` | The tool data, such as form values. A review with changes has no `data`. |

| Tool | Content |
| --- | --- |
| `comment` | `summary.comment` holds the human's text. The review has one or more targets and no changes. |
| `text-edit` | One `text` change on target 0. `oldValue` is the shown text. `value` is the proposed text. An empty `value` proposes deletion. |
| `form` | `data` holds the [named values](#forms). `summary.comment` holds `data-humagent-form-comment`. |

The server checks the envelope and the limits only. It stores `data` as JSON and rejects unknown review fields.

## Limits

| Field | Limit |
| --- | --- |
| Drafts per session | 100 |
| Unfinished feedback per session | 2,000 |
| Feedback per receipt | 100 |
| Comment and instruction | 4,000 characters each |
| Target text field and text edit | 50,000 characters each |

The server rejects `__proto__`, `constructor`, and `prototype` keys at every depth. All limits are in `LIMITS` in `src/shared/limits.ts`.

## Targets and revisions

A target holds an `id` when the element has an `id` or `data-humagent-id`. It also holds a `selector`, up to 4,000 characters of normalized `text`, and the click `point` relative to the element. A text target adds an `anchor` with the quote and its context.

Targets describe rendered content, not source lines. The page finds a target again with these rules:

1. Find one element by `id`, then one by `selector`. Its normalized text must equal `text`.
2. Otherwise, remove the position parts, such as `:nth-of-type()`, from the selector. Find one element with the same text.
3. For an HTML file, a draft of the current revision can also use positions to choose among elements with the same text. A local app's revision does not follow its DOM, so this rule does not apply to it.

A target whose element is gone, or whose text changed, is missing. The composer shows **Not found on this page**. Send skips that draft, and the draft stays pending. Humagent never moves a draft to a different element.

A hidden target is on the page, but the app hides it. The composer shows **Hidden**, or **Hidden by another draft** when a text preview covers it. A draft from another page of a local app shows **Other page**. Send delivers hidden drafts and drafts from other pages.

For a local app, the page address includes the fragment only for a hash route that starts with `#/` or `#!`. Other fragments, such as `#pricing`, stay on the same page.

Source revisions hash served HTML with SHA-256, excluding other assets. An HTTP revision follows the attached document, not nested frames, fragments, or status reads. File changes also trigger revision checks. After an HTML file changes, its page reloads once no unsaved input remains. See [refresh and recovery](usage.md#refresh-and-recovery).

The server owns drafts and delivery. The client manages selections and open editors. A new Send requires a waiting agent or unfinished feedback. Stored feedback remains available after disconnection or session ending.

## Status

| Status | Meaning |
| --- | --- |
| Pending | Saved on the server, not sent |
| Sending | The server turns the selected drafts and the instruction into one feedback |
| Queued | The server stored the feedback |
| Delivered | The agent received the feedback |
| Completed | The agent completed the receipt |
