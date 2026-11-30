import type { ChangeType, PluginFactory, ViewContext } from 'humagent/plugin';

function titleView({ elements, draft, submit, on }: ViewContext) {
  const element = elements()[0];
  if (!element) return;
  const label = document.createElement('label');
  label.textContent = 'Title';
  const input = document.createElement('input');
  const saved = draft?.changes[0];
  const oldValue = saved?.oldValue ?? element.getAttribute('title');
  input.value = typeof saved?.value === 'string' ? saved.value : element.getAttribute('title') ?? '';
  label.append(input);
  const save = document.createElement('button');
  save.type = 'button';
  save.textContent = 'Save title';
  on('click', save, () => void submit({
    changes: [{ id: 'title', type: 'rename-title', target: 0, value: input.value, oldValue }],
  }));
  return [label, save];
}

export default ((api) => {
  const change: ChangeType<string> = {
    validate: (value): value is string => typeof value === 'string' && value.length <= api.textLimit,
    describe: ({ value, oldValue }) => ({ label: 'Title', value, ...(oldValue === undefined ? {} : { oldValue }) }),
    properties: () => ['attribute:title'],
    apply(context, properties) {
      return api.attributeChange.apply({
        ...context, value: { name: 'title', value: context.value },
      }, properties);
    },
  };
  return {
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
  };
}) satisfies PluginFactory;
