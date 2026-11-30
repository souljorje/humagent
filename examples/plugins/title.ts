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
      api.validateText(value)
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
  validate: (value, { api }) => api.validateText(value),
  describe: ({ value, oldValue }) => ({
    label: 'Title',
    value,
    ...(oldValue === undefined ? {} : { oldValue }),
  }),
  prepare(context) {
    return context.api.changes.attribute.prepare({
      ...context,
      value: { name: 'title', value: context.value },
    });
  },
};

export default {
  id: 'title',
  label: 'Change title',
  comment: false,
  view: titleView,
  changes: { 'rename-title': change },
  summary: (_, summary) => ({
    ...summary,
    title: 'Title revision',
    items: summary.items.map((item) => ({ ...item, label: 'Page title' })),
  }),
} satisfies Plugin;
