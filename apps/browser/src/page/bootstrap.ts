import { BOOTSTRAP_ID, JSON_MIME } from '@humagent/contracts/wire';

export function readBootstrap<T>(): T | undefined {
  const script = document.getElementById(BOOTSTRAP_ID);
  if (!(script instanceof HTMLScriptElement) || script.type !== JSON_MIME)
    return;
  try {
    return JSON.parse(script.textContent ?? '') as T;
  } catch {
    return undefined;
  }
}
