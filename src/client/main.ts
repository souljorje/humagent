import comment from '../../plugins/comment';
import textEdit from '../../plugins/text-edit';
import type { OwnerBootstrap } from '@/protocol/contracts';
import { readBootstrap } from './page/bootstrap';
import { start } from './start';

const bootstrap = readBootstrap<OwnerBootstrap>();
if (bootstrap?.origin && bootstrap.page && bootstrap.revision)
  start(bootstrap, [comment, textEdit]);
