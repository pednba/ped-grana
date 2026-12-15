import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts'],
  format: 'esm',
  target: 'node22',
  platform: 'node',
  clean: true,
  // Pacotes do monorepo entram no bundle; dependências de terceiros (inclusive nativas) ficam em node_modules.
  noExternal: [/^@ped\//],
});
