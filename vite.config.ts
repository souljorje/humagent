/** Build the browser entries and the private Node runtime. */
import { dts } from 'rolldown-plugin-dts';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src',
  base: '/__humagent/',
  resolve: { alias: { '@': `${import.meta.dirname}/src` } },
  builder: {},
  oxc: { exclude: [/\.js$/, /\.d\.ts$/] },
  build: { minify: false, emptyOutDir: true },
  environments: {
    client: {
      build: {
        // Browsers download the client, so minify it. The Node runtime stays readable.
        minify: true,
        outDir: '../dist/client',
        manifest: true,
        rolldownOptions: {
          input: [
            '/client/main.ts',
            '/client/join.ts',
            '/client/page/capture.ts',
          ],
        },
      },
    },
    ssr: {
      build: {
        outDir: '../dist/node',
        rolldownOptions: {
          input: {
            cli: '/cli/index.ts',
            protocol: '/protocol/public.ts',
          },
          plugins: [
            dts({ generator: 'tsrs', entry: 'src/protocol/public.ts' }),
          ],
          preserveEntrySignatures: 'strict',
          output: { chunkFileNames: '[name]-[hash].js' },
        },
      },
    },
  },
});
