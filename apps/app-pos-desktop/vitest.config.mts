import { defineConfig } from 'vitest/config';

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/app-pos-desktop',
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    name: 'app-pos-desktop',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../coverage/apps/app-pos-desktop',
      provider: 'v8' as const,
    },
  },
}));
