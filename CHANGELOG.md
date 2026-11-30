# humagent

## 0.4.0

### Minor Changes

- b76cf46: `humagent SOURCE [--done RECEIPT]` opens or resumes a source, completes a receipt, and waits for feedback.
  Use `--no-wait` to exit after opening the source or completing the receipt.
- 35c975b: Pending reviews expose the marker position in `marker`. The server restores marker positions from existing sessions. The agent receives the same feedback fields.
- 3de025c: Feedback reviews share one envelope with `id`, `kind`, and optional `comment`, `data`, and `target` fields.
  `kind` names the plugin. `data` holds the edit or form content.
  `window.humagent.submit()` takes `{ data, comment? }` and returns `{ reviewId, status: 'pending' }`.
  The server checks the review envelope and its limits. The workspace applies plugin rules.
  Marked forms use `data-humagent-form` and `data-humagent-form-comment`.
  Built-in plugins declare their kind and return a tool from `page()`. The page host supplies the kind when saving.
  The package entry exports `createServer` in place of `createRuntime`.
  Session files from 0.3 are reported as unreadable.
  An unsent review is pending. One Send delivers one feedback entry. Results use `feedback[]` in place of `events[]`.
  Delivered feedback shows Agent working.
  One button opens the bar and turns on commenting.
  Deleting a stale form review preserves the current form. Reopening a text edit preserves text that the app replaced.
  Update the agent skill with `npx skills update humagent`.
  
  Use the source command in place of the removed `open`, `wait`, and `ack` commands.

### Patch Changes

- 3de025c: Use `host.annotating` to interact with the page editor.
- cf2ed27: Separate keyboard handling and layout observation from annotation setup.
- 4f5e3e8: An agent can wait again after it cancels a request. The control server returns a generic error for unexpected failures.
  The server accepts JSON media types regardless of case and enforces its 256 KiB limit on streamed requests.
  Public control routes list their allowed methods when they return HTTP 405.
- bffe4c9: Compile the package with the ESNext target.
- fe53c61: The app proxy refuses raw requests that name another host in their path.
- 2d5503f: Group form controls by name without copying the group for each additional control.
- 2d5503f: Marked forms report field-read and save errors. A successful retry clears the form error.
- 2d5503f: Send waits for form input that is still saving. Unsaved form input blocks the automatic reload.
- cba537b: New sessions use full UUIDs as IDs again. Existing 12-character session IDs remain valid.
- 4f5e3e8: Update Hono and its Node.js adapter.
- 2d5503f: Keep a typed instruction when its save fails, and save it before Send.
- b13a3c7: Simplify how the SDK and server validate and copy JSON submissions.
- fe53c61: Missing page files return HTTP 404. Sending feedback on a deleted HTML file reports `NOT_FOUND`.
- 1f069a1: The overlay confirm button sits at the bottom of the comment field. Its hover keeps the light primary surface instead of turning dark.
- 1f069a1: The comment panel works on apps whose Content Security Policy blocks inline styles.
  Styles of the reviewed page cannot hide or move the comment panel and markers.
- 3de025c: Use `contract.validateReview` to check review data and target requirements.
  Use `contract.validateLocal` for optional page and bar data.
  Use `summary` to display a pending review in the bar.
- b13a3c7: The edit and form plugin entries are `src/plugins/edit/index.ts` and `src/plugins/form/index.ts`.
- cf2ed27: The first plugin to claim or block a pick takes priority on both press and click.
- b13a3c7: TypeScript exposes feedback, session snapshots, and JSON values as read-only. Create a new value to edit a snapshot.
- b13a3c7: The workspace refuses unexpected local data on a review with a marker.
- b13a3c7: Invalid review kinds now use the same error message for missing, oversized, and malformed values.
- fe53c61: Separate file serving, application proxying, authorization, and session routes from server startup.
- fe53c61: Unlisted session operations require the control token.
- fe53c61: Apps can attach when their Content Security Policy permits same-origin scripts and blocks inline scripts.
- cf2ed27: Separate text preview cleanup from drawing pending edits.
- b13a3c7: Collect tooltip buttons directly from new page elements.
- 1f069a1: Tooltips wrap at 280 pixels instead of spreading across the screen.
- bffe4c9: The package ships one browser build and one Node.js build. The demo is `demos/VERSION/index.html`.
- 2d5503f: Simplify how the workspace determines agent status and protects unfinished edits.

## 0.3.1

### Patch Changes

- 5d2fe9d: Keep proxied server-sent event streams open while idle and forward their headers immediately.

## 0.3.0

### Minor Changes

- 05f0f9f: Show “Feedback sent” until the agent confirms work with `ack --start`.
  Keep completion acknowledgment separate so unfinished feedback and text previews remain available.

### Patch Changes

- 05f0f9f: Add a copyable agent command to the demo's Connect step.

## 0.2.0

### Minor Changes

- fe24f88: The event field `message` is now `instruction`. The agent state `waiting` is now `connected`. The reviewed file or app is now `source` instead of `target` in `wait` results, `status` output, and the open request.
- d0347b4: Feedback items carry `kind`, which names their content key. `replacement` is now `edit`, and `values` is now `form`, in items and in `submit()`. The form attribute `data-humagent-message` is now `data-humagent-comment`. Session files from 0.1 are reported as unreadable.

## 0.1.0

Initial release.

- Open a local HTML file or an HTTP localhost app in a review workspace with `humagent open`. Try it with `humagent demo`.
- Comment on page elements and edit plain text in place. Humagent shows the proposed text and does not change source files.
- Collect answers from forms marked with `data-humagent-id`. Page scripts can add data with `window.humagent.submit()`.
- Send comments, text edits, form answers, and an overall instruction to the agent as one event.
- Receive events in any agent harness with `humagent wait`. Complete them with `humagent ack`. Unacknowledged events return on the next `wait`.
- Keep drafts and the overall instruction on the local server. They survive browser reloads and server restarts.
- Detect source changes. Stale drafts block Send until you recreate or remove them.
- Run locally on Node.js 24+ or Bun 1.4.4+, without an account or API key. Pages load in sandboxed frames on separate loopback origins.
- Install the agent skill separately with `npx skills add souljorje/humagent`.
