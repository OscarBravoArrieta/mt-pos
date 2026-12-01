import { defineConfig } from 'vitest/config';

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/pos/feature-sale',
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    name: 'pos-feature-sale',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../coverage/libs/pos/feature-sale',
      provider: 'v8' as const,
    },
  },
}));
