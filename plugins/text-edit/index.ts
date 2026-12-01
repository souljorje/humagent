import type { DraftInput, Plugin, ViewContext } from 'humagent/plugin';

function selectEditor(editor: HTMLElement) {
  editor.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(editor);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function editorKey(
  event: KeyboardEvent,
  context: ViewContext,
  save: () => void,
) {
  event.stopPropagation();
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    context.cancel();
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    save();
  }
}

function editText(context: ViewContext) {
  const node = context.textNode;
  if (!node) return;
  const previous = context.draft?.changes.find(({ type }) => type === 'text');
  const visible =
    typeof previous?.value === 'string' ? previous.value : node.data;
  const original =
    typeof previous?.oldValue === 'string' ? previous.oldValue : node.data;
  const editor = document.createElement('span');
  editor.contentEditable = 'plaintext-only';
  editor.role = 'textbox';
  editor.ariaLabel = 'Edit text';
  editor.spellcheck = false;
  editor.textContent = visible;
  const input = (): DraftInput | undefined => {
    const value = editor.innerText.replace(/\r\n/g, '\n');
    if (
      value !== visible &&
      context.api.changes.text.validate(value) === undefined
    )
      return {
        changes: [
          {
            id: previous?.id ?? 'text',
            type: 'text',
            target: 0,
            value,
            oldValue: original,
          },
        ],
      };
  };
  const submit = () => {
    const next = input();
    if (next) void context.submit(next);
  };
  editor.addEventListener('input', (event) => {
    event.stopPropagation();
    context.setSave(input());
  });
  editor.addEventListener('keydown', (event) =>
    editorKey(event, context, submit),
  );
  editor.addEventListener('beforeinput', (event) => {
    if (event.inputType !== 'insertParagraph' || event.isComposing) return;
    event.preventDefault();
    submit();
  });
  context.setSave(undefined);
  context.inline(editor);
  selectEditor(editor);
}

export default {
  id: 'text-edit',
  label: 'Text edit',
  trigger: 'dblclick',
  target: 'text',
  guidance:
    'Find the source text using oldValue and the anchor quote, prefix, and suffix. Replace it with the proposed value.',
  comment: false,
  view: editText,
} satisfies Plugin;
