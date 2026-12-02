import type { OwnerBootstrap } from '@/protocol/contracts';

import comment from '../../plugins/comment';
import textEdit from '../../plugins/text-edit';
import { readBootstrap } from './page/bootstrap';
import { start } from './start';

const bootstrap = readBootstrap<OwnerBootstrap>();
if (bootstrap?.origin && bootstrap.page && bootstrap.revision)
  start(bootstrap, [comment, textEdit]);
