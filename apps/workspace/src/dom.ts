/** Helpers for rendering code, which builds Humagent's own DOM. */

/** Create an HTML element with optional DOM properties. */
export function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  { dataset, ...properties }: Partial<HTMLElementTagNameMap[K]> = {},
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (dataset) Object.assign(element.dataset, dataset);
  return Object.assign(element, properties);
}
/** Whether a key press belongs to IME composition. Safari reports the confirming Enter only by key code 229. */
export const isComposing = (event: KeyboardEvent) =>
  event.isComposing || event.keyCode === 229;

/** Write text only when it changes, so live regions do not announce it again. */
export function setText(el: Element, text: string) {
  if (el.textContent !== text) el.textContent = text;
}
/** Where a press landed, in viewport pixels. A keyboard activation has no position. */
export function clickPoint(
  event: MouseEvent,
): { x: number; y: number } | undefined {
  return (event.isTrusted && event.detail > 0) || event.clientX || event.clientY
    ? { x: event.clientX, y: event.clientY }
    : undefined;
}
