import type { OwnerBootstrap } from '@humagent/contracts/wire';

import { readBootstrap } from './page/bootstrap';
import textEdit from './plugins/text-edit/index';
import { start } from './start';

const bootstrap = readBootstrap<OwnerBootstrap>();
if (bootstrap?.origin && bootstrap.page && bootstrap.revision)
  start(bootstrap, [textEdit]);
