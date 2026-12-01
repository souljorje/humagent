import type { OwnerBootstrap } from '@/protocol/contracts';

import comment from '../../plugins/comment';
import textEdit from '../../plugins/text-edit';
import { definePageApi } from './core/page-api';
import { readBootstrap } from './page/bootstrap';
import { start } from './start';

async function boot(
  bootstrap: OwnerBootstrap,
  connectPageApi: ReturnType<typeof definePageApi>,
) {
  const plugins = [comment, textEdit];
  if (bootstrap.demo) {
    const { default: brief } = await import('../../examples/plugins/brief');
    start(bootstrap, [...plugins, brief], connectPageApi);
  } else start(bootstrap, plugins, connectPageApi);
}

const bootstrap = readBootstrap<OwnerBootstrap>();
// Define the page API before the import, so that deferred page scripts find it.
if (bootstrap?.origin && bootstrap.page && bootstrap.revision) {
  const finishStartup = definePageApi();
  boot(bootstrap, finishStartup).catch((error: unknown) => {
    finishStartup(new Error('Humagent could not start. Reload the page.'));
    console.error(error);
  });
}
