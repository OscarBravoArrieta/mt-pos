import { defineConfig } from 'vitest/config';

export default defineConfig(() => ({
  // En Windows, Nx puede entregar la unidad en minúscula (c:) y Vite cargaría módulos dos veces.
  root: import.meta.dirname.replace(/^[a-z]:/, (d) => d.toUpperCase()),
  cacheDir: '../../../node_modules/.vite/libs/pos/mobile-runtime',
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    name: 'pos-mobile-runtime',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../coverage/libs/pos/mobile-runtime',
      provider: 'v8' as const,
    },
  },
}));
