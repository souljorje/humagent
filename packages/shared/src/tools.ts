/** The core Comment tool. A click opens it by default. */
export const commentTool = {
  id: 'comment',
  label: 'Comment',
  guidance:
    "`summary.comment` is the user's note. It applies to each element in `targets`, in selection order. Find each element in the source. Change the source as the note asks.",
} as const;

/** The core tool of page forms. Each form with `data-humagent-form` saves one draft. */
export const formTool = {
  id: 'form',
  label: 'Form',
  guidance:
    'The user answered a form on the page. `data` holds each answer by field name: a string, a boolean, an array, or null. `summary` shows each field label with its visible answer. `summary.comment` tells what the answers mean. The review has no targets. Use the answers as `summary.comment` and the task tell you.',
} as const;

/** The core tool for the instruction accepted by Send. */
export const instructionTool = {
  id: 'instruction',
  label: 'Instruction',
  guidance:
    "`summary.comment` holds the user's instruction. It applies to every other review in the same submission. The instruction has no targets or changes.",
} as const;
