import type { DraftInput, Plugin, ViewContext } from '#workspace/plugin-api';

import manifest from './humagent.json';

function select(range: Range) {
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function selectEditor(editor: HTMLElement) {
  editor.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(editor);
  select(range);
}

function plainText(node: Node): string {
  if (node instanceof Text) return node.data;
  if (node instanceof HTMLBRElement)
    return node.hasAttribute('data-humagent-placeholder') ? '' : '\n';
  return Array.from(node.childNodes, plainText).join('');
}

function insertText(editor: HTMLElement, text: string, range?: Range) {
  if (
    editor.contentEditable === 'false' ||
    !range ||
    !editor.contains(range.commonAncestorContainer)
  )
    return;
  const fragment = document.createDocumentFragment();
  for (const [index, line] of text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .entries()) {
    if (index) fragment.append(document.createElement('br'));
    fragment.append(document.createTextNode(line));
  }
  const last = fragment.lastChild!;
  range.deleteContents();
  range.insertNode(fragment);
  if (!editor.querySelector('[data-humagent-placeholder]')) {
    const placeholder = document.createElement('br');
    placeholder.dataset.humagentPlaceholder = '';
    editor.append(placeholder);
  }
  range.setStart(last, last.textContent?.length ?? 0);
  range.collapse(true);
  select(range);
  editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
}

function selectionRange() {
  const selection = document.getSelection();
  return selection?.rangeCount ? selection.getRangeAt(0) : undefined;
}

function dropRange({ clientX, clientY }: DragEvent) {
  const point = document.caretPositionFromPoint?.(clientX, clientY);
  if (!point)
    return document.caretRangeFromPoint?.(clientX, clientY) ?? undefined;
  const range = document.createRange();
  range.setStart(point.offsetNode, point.offset);
  range.collapse(true);
  return range;
}

function editorKey(
  event: KeyboardEvent,
  editor: HTMLElement,
  context: ViewContext,
  save: () => void,
) {
  event.stopPropagation();
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    context.cancel();
    context.close();
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    if (event.shiftKey) insertText(editor, '\n', selectionRange());
    else save();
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
  editor.ariaMultiLine = 'true';
  editor.spellcheck = false;
  editor.textContent = visible;
  editor.toggleAttribute('data-humagent-empty', !visible);
  const input = (): DraftInput | undefined => {
    // Native deletion can leave a single line break to show the empty caret.
    const value = (
      editor.innerHTML === '<br>' ? '' : plainText(editor)
    ).replace(/\r\n?/g, '\n');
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
  const confirm = async () => {
    const next = input();
    if (next && (await context.confirm(next))) context.close();
  };
  const options = { signal: context.signal };
  editor.addEventListener(
    'input',
    (event) => {
      event.stopPropagation();
      editor.toggleAttribute('data-humagent-empty', !editor.textContent);
      const next = input();
      if (next?.changes) context.preview(next.changes);
      else context.cancel();
      context.setConfirm(next);
    },
    options,
  );
  editor.addEventListener(
    'keydown',
    (event) => editorKey(event, editor, context, confirm),
    options,
  );
  editor.addEventListener(
    'beforeinput',
    (event) => {
      if (event.isComposing) return;
      if (event.inputType === 'insertParagraph') {
        event.preventDefault();
        confirm();
      } else if (event.inputType === 'insertLineBreak') {
        event.preventDefault();
        insertText(editor, '\n', selectionRange());
      }
    },
    options,
  );
  editor.addEventListener(
    'paste',
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      insertText(
        editor,
        event.clipboardData?.getData('text/plain') ?? '',
        selectionRange(),
      );
    },
    options,
  );
  editor.addEventListener(
    'drop',
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      insertText(
        editor,
        event.dataTransfer?.getData('text/plain') ?? '',
        dropRange(event),
      );
    },
    options,
  );
  context.setConfirm(undefined);
  context.inline(editor);
  selectEditor(editor);
}

export default {
  ...manifest,
  icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l4-.8L20 7l-3-3L5 16l-1 4ZM14 7l3 3"/></svg>',
  trigger: 'dblclick',
  target: 'text',
  // A text edit stands alone: its change says what to do (the owner, 2026-12-03).
  comment: false,
  view: editText,
} satisfies Plugin;
