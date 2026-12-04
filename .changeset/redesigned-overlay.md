---
"humagent": minor
---

Humagent 0.5.0 redesigns the page overlay and the feedback format.

**New for the owner and the agent**

- The overlay is one glass composer in the corner of the page. It shows the agent status, the pending drafts, the instruction field, and **Send**. Numbered markers show each draft on the page.
- The page acts normally in Browse mode. Select **Give feedback**, or press Alt+S, to start Select mode. In Select mode, a click selects an element. The arrow keys and Enter also select elements.
- Comment on one element, or Shift-click to comment on several elements in one draft.
- Double-click text to edit it in place, in Browse mode or in Select mode. The page shows the new text as a preview until the agent completes the receipt.
- A page form with `data-humagent-form` keeps its answers in one draft. Each change saves the draft.
- Type an instruction for the whole feedback. **Send** delivers the instruction and the drafts as one feedback. Send waits for form saves that are still in progress.
- A page from an HTML file reloads about 1 second after the file changes. An open editor, an unsaved instruction, a form save, or a Send in progress delays the reload. Drafts stay. A draft whose target is gone shows "Not found on this page" and stays pending.
- A local app loads through a proxy on a separate loopback origin. The proxy forwards the dev server's own reload connection.
- `humagent wait SOURCE` is the full form of `humagent SOURCE`. `humagent clean` removes ended artifacts.
- `humagent tools` lists each tool with its guidance. The guidance tells the agent how to apply the reviews of that tool. The agent skill points to it.

**Breaking changes**

- Humagent requires Node.js 26 or later, or Bun 1.4.5 or later.
- Use `humagent --help` and `humagent --version`. Humagent removed `-h`, `-v`, and the `help` command.
- The runtime leaves the old `sessions/` directory untouched. `humagent status` lists unreadable files in `artifacts/`. Finish work with your current version before you upgrade.
- The delivery format changed. Each review has `tool`, `targets`, `changes`, `summary`, and `context`, and `kind` is gone. Read [Feedback format](https://github.com/souljorje/humagent/blob/main/docs/reference.md#feedback-format). Update the agent skill with `npx skills update humagent`.
- `window.humagent.submit()` is gone. Use a page form with `data-humagent-form` for structured answers.
- `humagent end` refuses to end an artifact with pending drafts. Add `--discard` to remove them. Unfinished sent feedback stays for the agent.
- `humagent/feedback` is now `humagent/protocol`. It exports the delivery types and the schemas that validate a delivery. Change your imports.
- The root `humagent` import is gone. It exported the server. Start the server with the `humagent` command.
