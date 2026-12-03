export function readBootstrap<T>(): T | undefined {
  const script = document.getElementById('__humagent-bootstrap');
  if (
    !(script instanceof HTMLScriptElement) ||
    script.type !== 'application/json'
  )
    return;
  try {
    return JSON.parse(script.textContent ?? '') as T;
  } catch {
    return undefined;
  }
}
