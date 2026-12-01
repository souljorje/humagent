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
            protocol: '/protocol/index.ts',
            plugin: '/plugin-api.ts',
          },
          plugins: [
            dts({ generator: 'tsrs', tsconfig: 'tsconfig.build.json' }),
          ],
          preserveEntrySignatures: 'strict',
          output: { chunkFileNames: '[name]-[hash].js' },
        },
      },
    },
  },
});
