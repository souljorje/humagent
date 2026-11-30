import type { PluginFactory, ViewContext } from 'humagent/plugin';

function selectEditor(editor: HTMLElement) {
  editor.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(editor);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function editorKey(event: KeyboardEvent, context: ViewContext, save: () => void) {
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

function editText(context: ViewContext, limit: number) {
  const node = context.textNode;
  if (!node) return;
  const previous = context.draft?.changes.find(({ type }) => type === 'text');
  const visible = typeof previous?.value === 'string' ? previous.value : node.data;
  const original = typeof previous?.oldValue === 'string' ? previous.oldValue : node.data;
  const editor = document.createElement('span');
  editor.contentEditable = 'plaintext-only';
  editor.role = 'textbox';
  editor.ariaLabel = 'Edit text';
  editor.spellcheck = false;
  editor.textContent = visible;
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'primary';
  save.textContent = 'Save';
  let writable: boolean | undefined;
  let submitting = false;
  const value = () => editor.innerText.replace(/\r\n/g, '\n');
  const changed = (next: string) => next !== visible && next.length <= limit;
  const update = () => {
    save.disabled = !writable || submitting || !changed(value());
  };
  const submit = async () => {
    const next = value();
    if (submitting || !changed(next)) return;
    submitting = true;
    save.disabled = true;
    editor.contentEditable = 'false';
    if (await context.submit({
      changes: [{ id: previous?.id ?? 'text', type: 'text', target: 0, value: next, oldValue: original }],
    })) return;
    editor.contentEditable = 'plaintext-only';
    submitting = false;
    update();
  };
  editor.addEventListener('input', (event) => {
    event.stopPropagation();
    update();
  });
  editor.addEventListener('keydown', (event) => editorKey(event, context, () => void submit()));
  editor.addEventListener('beforeinput', (event) => {
    if (event.inputType !== 'insertParagraph' || event.isComposing) return;
    event.preventDefault();
    void submit();
  });
  context.on('click', save, () => void submit());
  context.onWriteAvailability((available) => {
    if (writable === available) return;
    writable = available;
    update();
  });
  context.inline(editor);
  selectEditor(editor);
  return save;
}

export default ((api) => ({
  id: 'text-edit',
  label: 'Text edit',
  trigger: 'dblclick',
  guidance: 'Replace the indexed text node with the proposed text.',
  comment: false,
  onPick: ({ textNode }) => !!textNode,
  view: (context) => editText(context, api.textLimit),
})) satisfies PluginFactory;
