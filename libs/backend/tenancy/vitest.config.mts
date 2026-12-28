import { defineConfig } from 'vitest/config';

export default defineConfig({
  // En Windows, Nx puede entregar la unidad en minúscula (c:) y Vite cargaría módulos dos veces.
  root: import.meta.dirname.replace(/^[a-z]:/, (d) => d.toUpperCase()),
  cacheDir: '../../../node_modules/.vite/libs/backend/tenancy',
  resolve: { tsconfigPaths: true },
  test: {
    name: 'backend-tenancy',
    globals: true,
    environment: 'node',
    // Hashes de contraseña reales y base en Neon: con todo lo afectado corriendo a
    // la vez pasan de los 5 s por defecto.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ['src/**/*.{test,spec}.ts'],
    passWithNoTests: true,
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../coverage/libs/backend/tenancy',
      provider: 'v8',
    },
  },
});
