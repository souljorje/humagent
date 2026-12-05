# Using Humagent

Open an existing local page or an agent-generated interface. See the [quick start](../README.md#quick-start).

Humagent supports Chrome 128+, Edge 128+, Firefox 147+, and Safari 26.2+ on desktop.
Support for `currententrychange` and `caretPositionFromPoint()` sets these minimum versions. [Navigation event support](https://caniuse.com/mdn-api_navigation_currententrychange_event), [caret position support](https://caniuse.com/mdn-api_document_caretpositionfrompoint).

## Connect an agent

Start from your agent with `/humagent ./page.html` or `/humagent http://localhost:3000`. The agent opens the page and waits for your feedback.

To open a hash route, use `/humagent http://localhost:3000/#/settings`.

The composer sits in the corner of the page. Its **Give feedback** button shows the agent status as a dot and counts your drafts. The instruction field and **Send** stay next to it.

- **Agent listening** means the agent waits for your feedback.
- **Agent working** means the agent has unfinished work.
- **Feedback queued** means the runtime accepted work for the agent.
- **No agent listening** means no agent waits and no work is queued.

You can send feedback whenever the runtime is connected. The runtime keeps accepted feedback for the agent.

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

Use the **Collect** and **Live** switch in the composer. In **Collect**, the default, confirmation saves a draft. In **Live**, confirmation sends one review immediately, even when the agent is away.

Your browser saves the choice for each artifact. New and reloaded tabs use the saved choice. Other open tabs keep their current choice. See [mode storage](architecture.md#plugin-interactions).

Type an instruction when useful. Choose **Send** to submit your drafts, including page form answers, with the instruction in either mode.

A page form keeps one draft that follows its fields. The **Give feedback** button counts it. Delete that draft in the composer to reset the form.

The open composer lists your drafts and the agent status. Errors appear above the composer, also while it is closed. Hover a draft to highlight its target. Text edits appear as an inline diff. Form drafts show their answers.

Sent reviews move from **Drafts** to **Outcomes**. The detail view includes reviews without markers. Sent reviews show their state. The detail view shows response text. A text preview stays while its review is Queued or Processing on the same revision.

Open a review that needs your response. Choose **Reply** and type your clarification in the Comment editor. Confirm to return the same review to the agent's queue.

For other sent reviews, choose **Reply with review** to add a linked Comment when the page can find its targets.

Choose **Withdraw** when it appears in the review details or on the instruction row. The agent cannot acquire a Withdrawn review. Choose **Clear completed** to remove Completed reviews early. See [retention and cleanup](reference.md#server-and-storage).

## Refresh and recovery

The runtime saves drafts, the instruction, and accepted work in the artifact file. This input survives browser reloads and runtime restarts in the same data directory.

- **Changed source:** a page from an HTML file reloads on its own about 1 second after the file changes. Unsaved input delays the reload: an open editor, an unsaved instruction, a page form save, or a Send in progress. A page from a local app does not reload on its own. Its dev server reloads it through the proxy.
- **Drafts from an older revision:** Send delivers them when the page finds their targets. Each review keeps its revision in `context.revision`.
- **Missing target:** the composer shows **Not found on this page**. Send skips that draft, and it stays pending. See [targets](reference.md#targets-and-revisions).
- **Unfinished input:** confirm or cancel it before reloading. The server does not store open editors.
- **Save error:** keep the tab open until the server saves your input.
- **Changed in another tab:** the tab refreshes its saved state and keeps your input. Review the current state before you edit again or delete the draft.
- **Unknown Send result:** Select **Retry Send** to check the result of the same operation.
- **Unknown Live Confirm result:** Confirm again to check the earlier result. If the runtime accepted it, Confirm once more to send your newer input.
- **Expired request:** The editor keeps unsaved input. Check the current feedback before you try again. See the [operation deadline](architecture.md#feedback-lifecycle).
- **Runtime restart:** Run `humagent wait SOURCE --no-wait` again. Use the URL from the command.

See the [reference](reference.md#status) for status meanings and the [security limits](../SECURITY.md).
