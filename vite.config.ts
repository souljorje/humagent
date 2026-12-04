/** Build the browser entries and the private Node runtime. */
import { BROWSER_ENTRY, RESERVED_PATH } from '@humagent/contracts/wire';
import { dts } from 'rolldown-plugin-dts';
import { defineConfig, type Plugin } from 'vite';

const browserSource =
  /^(?:apps\/workspace\/src\/|packages\/shared\/src\/|packages\/contracts\/src\/wire\.ts$|packages\/client\/src\/(?:owner|request|reply)\.ts$)/;
const browserDependencies =
  /^node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?(?:@orpc\/(?:client|shared)|@standard-server\/(?:core|fetch|shared))\//;

function browserBoundary(): Plugin {
  return {
    name: 'humagent-browser-boundary',
    applyToEnvironment: (environment) => environment.name === 'client',
    moduleParsed({ id }) {
      const source = id.replace(import.meta.dirname + '/', '').split('?')[0]!;
      if (!browserSource.test(source) && !browserDependencies.test(source))
        this.error(`Module is outside the browser boundary: ${id}`);
    },
  };
}

const protocolEntry = 'packages/contracts/src/protocol.ts';

export default defineConfig({
  base: RESERVED_PATH + '/',
  plugins: [browserBoundary()],
  builder: {},
  oxc: { exclude: [/\.js$/, /\.d\.ts$/] },
  build: { minify: false, emptyOutDir: true },
  environments: {
    client: {
      build: {
        // Browsers download the client, so minify it. The Node runtime stays readable.
        minify: true,
        outDir: 'dist/client',
        manifest: true,
        reportCompressedSize: true,
        rolldownOptions: {
          input: {
            [BROWSER_ENTRY.main]: '@humagent/workspace/main',
            [BROWSER_ENTRY.join]: '@humagent/workspace/join',
            [BROWSER_ENTRY.capture]: '@humagent/workspace/capture',
          },
        },
      },
    },
    ssr: {
      resolve: { noExternal: [/^@humagent\//] },
      build: {
        outDir: 'dist/node',
        rolldownOptions: {
          input: {
            cli: '@humagent/cli',
            protocol: protocolEntry,
          },
          plugins: [dts({ generator: 'tsrs', entry: protocolEntry })],
          preserveEntrySignatures: 'strict',
          output: { chunkFileNames: '[name]-[hash].js' },
        },
      },
    },
  },
});
