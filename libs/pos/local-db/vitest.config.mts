import { defineConfig } from 'vitest/config';

export default defineConfig({
  // En Windows, Nx puede entregar la unidad en minúscula (c:) y Vite cargaría módulos dos veces.
  root: import.meta.dirname.replace(/^[a-z]:/, (d) => d.toUpperCase()),
  cacheDir: '../../../node_modules/.vite/libs/pos/local-db',
  resolve: { tsconfigPaths: true },
  test: {
    name: 'pos-local-db',
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts'],
    passWithNoTests: true,
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../coverage/libs/pos/local-db',
      provider: 'v8',
    },
  },
});
