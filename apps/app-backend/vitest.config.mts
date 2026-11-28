import { defineConfig } from 'vitest/config';

export default defineConfig({
  // En Windows, Nx puede entregar la unidad en minúscula (c:) y Vite cargaría módulos dos veces.
  root: import.meta.dirname.replace(/^[a-z]:/, (d) => d.toUpperCase()),
  cacheDir: '../../node_modules/.vite/apps/app-backend',
  resolve: { tsconfigPaths: true },
  test: {
    name: 'app-backend',
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts'],
    passWithNoTests: true,
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../coverage/apps/app-backend',
      provider: 'v8',
    },
  },
});
