import type { ChangeType, Plugin, ViewContext } from 'humagent/plugin';

function titleView({ api, elements, draft, setSave }: ViewContext) {
  const element = elements()[0];
  if (!element) return;
  const label = document.createElement('label');
  label.textContent = 'Title';
  const input = document.createElement('input');
  const saved = draft?.changes[0];
  const oldValue = saved?.oldValue ?? element.getAttribute('title');
  input.value =
    typeof saved?.value === 'string'
      ? saved.value
      : (element.getAttribute('title') ?? '');
  label.append(input);
  const update = () => {
    const value = input.value;
    setSave(
      api.changes.text.validate(value) === undefined
        ? {
            changes: [
              { id: 'title', type: 'rename-title', target: 0, value, oldValue },
            ],
          }
        : undefined,
      'Save title',
    );
  };
  input.addEventListener('input', update);
  update();
  return label;
}

const change: ChangeType<string> = {
  validate: (value, context) => context?.api.changes.text.validate(value),
  describe: ({ value, oldValue }) => ({
    label: 'Title',
    value,
    ...(oldValue === undefined ? {} : { oldValue }),
  }),
  prepare(context) {
    const attribute = context.api.changes.attribute.prepare({
      ...context,
      value: { name: 'title', value: context.value },
    });
    if (!attribute) return;
    return {
      keys: attribute.keys,
      apply(winners) {
        const undo = attribute.apply(winners);
        if (!winners.has(context.api.keys.attribute('title'))) return undo;
        const badge = document.createElement('strong');
        badge.dataset.titlePreview = '';
        badge.textContent = 'Title draft';
        const preview = context.preview(badge);
        context.element.append(preview);
        return () => {
          preview.remove();
          undo();
        };
      },
    };
  },
};

export default {
  id: 'title',
  label: 'Change title',
  comment: false,
  styles: `
    @keyframes review-motion { from, to { opacity: 0.9; } }
    input, textarea, button, strong { color: rgb(202, 80, 216) !important; }
    input, strong { animation: 1s both paused review-motion; }
    strong { font: 14px system-ui; margin-inline-start: 8px; }
  `,
  view: titleView,
  changes: { 'rename-title': change },
  summary: (_, summary) => ({
    ...summary,
    title: 'Title revision',
    items: summary.items.map((item) => ({ ...item, label: 'Page title' })),
  }),
} satisfies Plugin;
