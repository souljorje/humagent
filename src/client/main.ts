import type { OwnerBootstrap } from '@/protocol/contracts';

import comment from '../../plugins/comment';
import textEdit from '../../plugins/text-edit';
import { readBootstrap } from './page/bootstrap';
import { start } from './start';

async function boot(bootstrap: OwnerBootstrap) {
  const plugins = [comment, textEdit];
  if (bootstrap.demo) {
    const { default: brief } = await import('../../examples/plugins/brief');
    start(bootstrap, [...plugins, brief]);
  } else start(bootstrap, plugins);
}

const bootstrap = readBootstrap<OwnerBootstrap>();
if (bootstrap?.origin && bootstrap.page && bootstrap.revision)
  void boot(bootstrap);
