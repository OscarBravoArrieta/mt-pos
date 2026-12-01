import { defineConfig } from 'vitest/config';

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/backend/feature-sync',
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    name: 'backend-feature-sync',
    watch: false,
    globals: true,
    environment: 'node',
    // Pruebas de integración contra Neon (otra región): más tiempo que el valor por defecto.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../coverage/libs/backend/feature-sync',
      provider: 'v8' as const,
    },
  },
}));
