/// <reference types='vitest' />
import { defineConfig } from 'vite';
import angular from '@analogjs/vite-plugin-angular';

export default defineConfig(() => ({
  // En Windows, Nx puede entregar la unidad en minúscula (c:) y Vite cargaría módulos dos veces.
  root: import.meta.dirname.replace(/^[a-z]:/, (d) => d.toUpperCase()),
  cacheDir: '../../../node_modules/.vite/libs/shared/tailadmin',
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [angular()],
  // Uncomment this if you are using workers.
  // worker: {
  //  plugins: [],
  // },
  test: {
    name: 'shared-tailadmin',
    watch: false,
    globals: true,
    environment: 'jsdom',
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    setupFiles: ['src/test-setup.ts'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../../coverage/libs/shared/tailadmin',
      provider: 'v8' as const,
    },
  },
}));
