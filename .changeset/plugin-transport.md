---
'humagent': minor
---

Feedback reviews share one envelope with `id`, `kind`, and optional `comment`, `data`, and `target` fields.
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
