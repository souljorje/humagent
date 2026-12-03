/** What an agent reads about a tool. The client and the CLI share these facts. */
export interface ToolInfo {
  readonly id: string;
  readonly label: string;
  /** How an agent reads and applies the reviews of the tool. */
  readonly guidance: string;
}

/** The core Comment tool. A click opens it by default. */
export const commentTool: ToolInfo = {
  id: 'comment',
  label: 'Comment',
  guidance:
    "`summary.comment` is the user's note. It applies to each element in `targets`, in selection order. Find each element in the source. Change the source as the note asks.",
};

/** The core tool of page forms. Each form with `data-humagent-form` saves one draft. */
export const formTool: ToolInfo = {
  id: 'form',
  label: 'Form',
  guidance:
    'The user answered a form on the page. `data` holds each answer by field name: a string, a boolean, an array, or null. `summary` shows each field label with its visible answer. `summary.comment` tells what the answers mean. The review has no targets. Use the answers as `summary.comment` and the task tell you.',
};
