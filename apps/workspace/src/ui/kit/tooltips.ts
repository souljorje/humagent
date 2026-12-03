import { createElement } from '#workspace/dom';

interface Tooltip {
  readonly root: ShadowRoot;
  readonly element: HTMLElement;
  /** The element that the tooltip describes. */
  active: HTMLElement | null;
  /** The area whose top edge the tooltip of a control stays above, if any. */
  readonly area: (control: HTMLElement) => Element | null;
  timer?: ReturnType<typeof setTimeout>;
}

const MARGIN = 12;
const GAP = 8;
const HOVER_DELAY = 250;
function labelOf(anchor: HTMLElement) {
  const control =
    anchor instanceof HTMLButtonElement ? anchor : anchor.firstElementChild;
  return (
    (control instanceof HTMLElement && control.dataset.tooltip) ||
    control?.getAttribute('aria-label') ||
    control?.textContent ||
    ''
  );
}

const controlOf = (event: Event) =>
  event
    .composedPath()
    .find(
      (target): target is HTMLElement =>
        target instanceof HTMLElement &&
        target.matches('button,.tooltip-anchor'),
    );

const within = (value: number, size: number, limit: number) =>
  Math.max(MARGIN, Math.min(value, limit - size - MARGIN));

function setPixels(el: HTMLElement, side: 'left' | 'top', value: number) {
  const pixels = `${value}px`;
  if (el.style[side] !== pixels) el.style[side] = pixels;
}

/** Above its target and its area, or below the target when there is no room. */
function place(element: HTMLElement, target: DOMRect, area?: DOMRect) {
  const box = element.getBoundingClientRect();
  const left = target.left + (target.width - box.width) / 2;
  const above =
    Math.min(target.top, area?.top ?? target.top) - box.height - GAP;
  const top = above >= MARGIN ? above : target.bottom + GAP;
  setPixels(element, 'left', within(left, box.width, innerWidth));
  setPixels(element, 'top', within(top, box.height, innerHeight));
}

function hide(tooltip: Tooltip) {
  clearTimeout(tooltip.timer);
  tooltip.active?.removeAttribute('aria-describedby');
  tooltip.active = null;
  tooltip.element.hidden = true;
}

function position(tooltip: Tooltip) {
  const { active, element } = tooltip;
  if (!active || element.hidden) return;
  const rect = active.getBoundingClientRect();
  if (active.isConnected && rect.width && rect.height)
    place(element, rect, tooltip.area(active)?.getBoundingClientRect());
  else hide(tooltip);
}

function describe(tooltip: Tooltip, el: HTMLElement) {
  if (!el.isConnected || !el.getClientRects().length) return hide(tooltip);
  tooltip.element.textContent = labelOf(el);
  tooltip.element.hidden = false;
  el.setAttribute('aria-describedby', tooltip.element.id);
  position(tooltip);
}

function show(tooltip: Tooltip, el: HTMLElement | undefined, delay = 0) {
  if (!el || (tooltip.active === el && !tooltip.element.hidden)) return;
  hide(tooltip);
  tooltip.active = el;
  tooltip.timer = setTimeout(() => describe(tooltip, el), delay);
}

function onPointerout(tooltip: Tooltip, event: PointerEvent) {
  const next = event.relatedTarget;
  if (tooltip.active?.contains(tooltip.root.activeElement)) return;
  if (!(next instanceof Node) || !tooltip.active?.contains(next)) hide(tooltip);
}

function listen(tooltip: Tooltip, isMarker: (control: HTMLElement) => boolean) {
  const { root } = tooltip;
  root.addEventListener('pointerover', (event) =>
    show(tooltip, controlOf(event), HOVER_DELAY),
  );
  root.addEventListener('pointerout', (event) =>
    onPointerout(tooltip, event as PointerEvent),
  );
  // Keyboard focus shows the tooltip. Focus after a mouse press, or moved by code after one, does not.
  root.addEventListener('focusin', (event) => {
    const control = controlOf(event);
    if (control?.matches(':focus-visible')) show(tooltip, control);
  });
  root.addEventListener('focusout', () => hide(tooltip));
  for (const type of ['pointerdown', 'click', 'keydown'])
    root.addEventListener(
      type,
      (event) => {
        const { active } = tooltip;
        if (
          active &&
          (!isMarker(active) || event.composedPath().includes(active))
        )
          hide(tooltip);
      },
      true,
    );
  root.addEventListener('scroll', () => hide(tooltip), true);
  addEventListener('resize', () => position(tooltip));
}

/** Tooltips stay outside clipped panels. */
export function installTooltips(
  root: ShadowRoot,
  isMarker: (control: HTMLElement) => boolean,
  area: Tooltip['area'],
) {
  const tooltip: Tooltip = {
    root,
    element: createElement('div', {
      className: 'control-tooltip glass-surface',
      id: `tooltip-${crypto.randomUUID()}`,
      role: 'tooltip',
      hidden: true,
    }),
    active: null,
    area,
  };
  root.append(tooltip.element);
  listen(tooltip, isMarker);
  return (control: HTMLElement) => {
    const { active, element } = tooltip;
    if (!active || element.hidden) return;
    if (
      active === control ||
      (active.matches('.tooltip-anchor') &&
        active.firstElementChild === control)
    )
      describe(tooltip, active);
  };
}
