import { createElement } from '#workspace/dom';

import { icon } from './icons';

export function feedbackInput(maxLength: number, placeholder = '') {
  return createElement('textarea', {
    className: 'feedback-input',
    maxLength,
    placeholder,
    rows: 1,
  });
}

/** Fit a text field's height to its text. */
export function autosize(field: HTMLTextAreaElement) {
  field.style.height = 'auto';
  field.style.height = `${field.scrollHeight}px`;
}

export function button(
  label: string,
  artwork?: Parameters<typeof icon>[0],
  className = '',
) {
  const control = createElement('button', { type: 'button', className });
  if (artwork) control.innerHTML = icon(artwork);
  control.append(label);
  return control;
}

/** Give a disabled button a focus target for its tooltip. */
export function tooltipAnchor(control: HTMLButtonElement) {
  control.id ||= `control-${crypto.randomUUID()}`;
  const anchor = createElement('span', {
    className: 'tooltip-anchor',
    tabIndex: control.disabled ? 0 : -1,
  });
  anchor.setAttribute('aria-labelledby', control.id);
  control.before(anchor);
  anchor.append(control);
  new MutationObserver(() => {
    anchor.tabIndex = control.disabled ? 0 : -1;
  }).observe(control, { attributes: true, attributeFilter: ['disabled'] });
  return anchor;
}

type EventType = 'click' | 'input' | 'keydown';
type Handler = (event: Event) => void;
export type ControlEvents = (
  type: EventType,
  target: EventTarget,
  handler: Handler,
) => void;

function dispatch(
  root: ShadowRoot,
  handlers: WeakMap<EventTarget, Handler>,
  event: Event,
) {
  const path = event.composedPath();
  const boundary = path.indexOf(root);
  if (boundary < 0) return;
  for (const target of path.slice(0, boundary + 1))
    handlers.get(target)?.(event);
}

export function controlEvents(root: ShadowRoot): ControlEvents {
  const types = ['click', 'input', 'keydown'] as const;
  const handlers = {
    click: new WeakMap<EventTarget, Handler>(),
    input: new WeakMap<EventTarget, Handler>(),
    keydown: new WeakMap<EventTarget, Handler>(),
  };
  // Handle native events on the way in, before a source listener on the host
  // can stop propagation to the controls. Source events never enter this root.
  for (const type of types)
    root.host.addEventListener(
      type,
      (event) => dispatch(root, handlers[type], event),
      true,
    );
  return (type, target, handler) => handlers[type].set(target, handler);
}
