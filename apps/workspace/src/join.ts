import {
  type JoinBootstrap,
  OPEN_PATH,
  OWNER_KEY_STORAGE,
} from '@humagent/contracts/wire';

import { readBootstrap } from './page/bootstrap';

function join() {
  const key = location.hash.slice(1);
  const bootstrap = readBootstrap<JoinBootstrap>();
  if (!key || !bootstrap?.sourcePath) return;
  const source = new URL(bootstrap.sourcePath, location.origin);
  if (source.origin !== location.origin) return;
  history.replaceState(null, '', OPEN_PATH);
  localStorage.setItem(OWNER_KEY_STORAGE, key);
  location.replace(source.href);
}

join();
