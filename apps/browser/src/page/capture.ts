type CapturedEvent = MouseEvent | KeyboardEvent;

declare global {
  interface Window {
    __humagentCapture?: (handle: (event: CapturedEvent) => void) => void;
  }
}

// This classic script runs before the page can register capture listeners.
(() => {
  let handle: ((event: CapturedEvent) => void) | undefined;
  window.__humagentCapture = (capture) => {
    handle = capture;
    delete window.__humagentCapture;
  };
  const forward = (event: CapturedEvent) => handle?.(event);
  for (const type of [
    'pointerdown',
    'mousedown',
    'pointerup',
    'mouseup',
    'click',
    'dblclick',
    'keydown',
  ] as const)
    window.addEventListener(type, forward, true);
})();

export {};
