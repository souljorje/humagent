import './index.css';

const COPIED_TIME = 1500;

async function copy(button: HTMLButtonElement) {
  const command = button.previousElementSibling?.textContent ?? '';
  await navigator.clipboard.writeText(command);
  button.dataset.copied = '';
  setTimeout(() => delete button.dataset.copied, COPIED_TIME);
}

// Copy a command from the demo. A blocked clipboard changes nothing.
for (const button of document.querySelectorAll<HTMLButtonElement>(
  '[data-copy]',
))
  button.addEventListener('click', () => copy(button).catch(() => {}));

/** Save a draft from page code and show its review ID. */
async function submit(output: HTMLOutputElement) {
  try {
    if (!window.humagent) throw new Error('Humagent is not running.');
    const id = await window.humagent.submit({
      data: { plan: 'pilot-first', channels: ['email', 'web'] },
      comment: 'Revise the launch plan. Do not execute it.',
    });
    output.textContent = 'Saved draft ' + id;
  } catch (cause) {
    output.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}

for (const button of document.querySelectorAll<HTMLButtonElement>(
  '[data-submit]',
)) {
  const output = button.parentElement?.querySelector('output');
  if (output) button.addEventListener('click', () => submit(output));
}
