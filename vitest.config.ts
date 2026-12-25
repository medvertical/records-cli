import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { createWorkspaceAliases } from '../workspace-aliases';

const workspaceRoot = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
  css: {
    postcss: {},
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    root: '.',
  },
  resolve: {
    alias: createWorkspaceAliases(workspaceRoot),
  },
});
