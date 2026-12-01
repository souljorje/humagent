import brief from '../../examples/plugins/brief';
import copyNotes from '../../examples/plugins/copy-notes';
import title from '../../examples/plugins/title';
import comment from '../../plugins/comment';
import { readBootstrap } from '../../src/client/page/bootstrap';
import { start } from '../../src/client/start';
import type { Plugin } from '../../src/plugin-api';
import type { OwnerBootstrap } from '../../src/protocol';

export {
  anchorFromRange,
  anchorOffsets,
  captureAnchor,
  resolveAnchor,
  restoreAnchor,
  restoreRange,
  restoreSelection,
  textRuns,
} from '../../src/client/page/anchors';
export { pluginApi } from '../../src/client/page/changes';
export { applyPreviews, undoPreviews } from '../../src/client/page/previews';
export { findTarget, resolveTargetText } from '../../src/client/page/targets';

const copyNotesFixture: Plugin = {
  ...copyNotes,
  target: 'elements',
  fields(context) {
    const { limit } = copyNotes.fields(context);
    return {
      limit: {
        ...limit,
        type: {
          ...limit.type,
          validate(value, field) {
            if (value === 13) return 'Use a word limit other than 13.';
            return limit.type.validate(value, field);
          },
        },
      },
      purpose: {
        type: context.api.fields.text,
        label: 'Purpose',
        initial: 'Copy review',
      },
    };
  },
  view(context) {
    const layout = copyNotes.view(context);
    if (!layout.contains(context.form.field('limit')))
      throw new Error('The form replaced a rendered field.');
    const disable = document.createElement('button');
    disable.textContent = 'Disable host Save';
    disable.onclick = () => context.setSave(undefined, 'Save fixed limit');
    const replace = document.createElement('button');
    replace.textContent = 'Use fixed limit';
    replace.onclick = () =>
      context.setSave(
        { data: { limit: 40, purpose: 'Fixed limit' } },
        'Save fixed limit',
      );
    const submit = document.createElement('button');
    submit.textContent = 'Submit fixed limit';
    submit.onclick = () =>
      context.submit({ data: { limit: 48, purpose: 'Direct submit' } });
    const selected = document.createElement('output');
    selected.textContent = `Targets: ${context.elements().length}`;
    layout.append(disable, replace, submit, selected);
    return layout;
  },
};

const bootstrap = readBootstrap<OwnerBootstrap>();
if (bootstrap?.page)
  start(bootstrap, [comment, brief, copyNotesFixture, title]);
