# Using Humagent

Open an existing local page or an agent-generated interface. See the [quick start](../README.md#quick-start).

## Connect an agent

Start from your agent with `/humagent ./page.html` or `/humagent http://localhost:3000`. The agent opens the page and waits for your feedback.

The composer sits in the corner of the page. Its **Give feedback** button shows the agent status as a dot and counts your pending drafts. The instruction field and **Send** stay next to it.

- **Agent connected:** the agent waits for your feedback.
- **Agent working:** the agent received your feedback and has not completed it.
- **Feedback sent:** later feedback waits for the working agent.
- **No agent connected:** no agent waits and no feedback remains unfinished.

New sends require a waiting agent or unfinished feedback. Accepted feedback remains stored if the agent disconnects.

## Comment and edit

The page starts in Browse mode. Page controls act normally. Select **Give feedback**, or press Alt+S, to open the composer and start Select mode. In Select mode, a click selects an element and does not reach the page.

- Click an element to comment on it. Shift-click more elements to add them to the same comment.
- Use the arrow keys and Enter to select an element with the keyboard.
- Double-click plain text to edit it in place. This works in Browse mode and in Select mode.
- Confirm with Enter or the checkmark. Use Shift+Enter for a newline. Cancel with Escape.
- Native input fields remain comment targets.
- Select a numbered marker to edit or delete its draft.

A text edit shows the new text in the page as a preview. Repeated edits retain the original text and the draft. Humagent does not change source files.

The first outside click refocuses unfinished input. The second discards it. Escape cancels at once. Send stays blocked while input is unfinished.

Select **Give feedback** again, or press Escape, to return to Browse mode. Saved markers remain visible.

## Send feedback

Collect comments, text edits, or form answers. Type an instruction when useful. Choose **Send** to deliver them as one feedback.

A page form keeps one draft that follows its fields. The **Give feedback** button counts it. Delete that draft in the composer to reset the form.

The open composer lists your pending drafts and the agent status. Errors appear above the composer, also while it is closed. Hover a draft to highlight its target. Text edits appear as an inline diff. Form drafts show their answers.

A failed send keeps the drafts. The client then reads the current server state again. Sent drafts and their markers leave the list. Text previews remain until the agent completes the receipt or the source revision changes.

The agent reports results in its own chat. Completion does not grant permission for additional actions.

## Refresh and recovery

The server stores drafts and the instruction in the session file. This input survives browser reloads, other browsers, and server restarts while the data directory stays the same. Several tabs can edit one session.

- **Changed source:** a page from an HTML file reloads on its own about 1 second after the file changes. Unsaved input delays the reload: an open editor, an unsaved instruction, a page form save, or a Send in progress. A page from a local app does not reload on its own. Its dev server reloads it through the proxy.
- **Drafts from an older revision:** Send delivers them when the page finds their targets. Each review keeps its revision in `context.revision`.
- **Missing target:** the composer shows **Not found on this page**. Send skips that draft, and it stays pending. See [targets](reference.md#targets-and-revisions).
- **Unfinished input:** confirm or cancel it before reloading. The server does not store open editors.
- **Save error:** keep the tab open until the server saves your input.
- **Server restart:** run `humagent SOURCE` again. It reuses the saved session. Use the new URL.

The open composer can also end the session. Ending discards pending drafts after you confirm. Unfinished sent feedback stays for the agent. The ended session rejects new sends.

See the [reference](reference.md#status) for status meanings and the [security limits](../SECURITY.md).
