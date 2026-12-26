import { builtinModules } from 'node:module';
import nx from '@nx/eslint-plugin';

// Módulos de Node que el código `platform:agnostic` no puede usar: todos los
// de `builtinModules` (fs, crypto, async_hooks, zlib...), con o sin `node:`.
// `bannedExternalImports` de enforce-module-boundaries solo ve paquetes de npm,
// no los módulos de Node, así que se bloquean aquí con no-restricted-imports.
const NODE_BUILTINS = builtinModules.filter((name) => !name.startsWith('_'));

/**
 * Reglas extra para las librerías `platform:agnostic` (código que corre igual
 * en la caja y en el backend). Cada una la agrega en su eslint.config.mjs:
 * `export default [...baseConfig, ...agnosticPlatformConfig];`
 * Las pruebas quedan fuera: pueden usar Node (p. ej. `node:sqlite`).
 */
export const agnosticPlatformConfig = [
  {
    files: ['src/**/*.ts'],
    // src/testing: ayudantes de prueba en Node (p. ej. node:sqlite), fuera de la librería.
    ignores: ['src/**/*.spec.ts', 'src/**/*.test.ts', 'src/testing/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: NODE_BUILTINS.map((name) => ({
            name,
            message:
              'Código platform:agnostic: no usa módulos de Node (ver docs/configuracion-librerias.md §4).',
          })),
          patterns: [
            {
              group: ['node:*'],
              message:
                'Código platform:agnostic: no usa módulos de Node (ver docs/configuracion-librerias.md §4).',
            },
          ],
        },
      ],
    },
  },
];

/**
 * Reglas extra para las librerías de la caja (`libs/pos/*`). Una sentencia o un
 * `appendToOutbox` sin `await` dentro de `transaction()` puede llegar después
 * del COMMIT: el adaptador la rechaza y la venta queda sin su evento (regla 4;
 * contrato de `LocalDatabase`, punto 1). Necesita los tipos, así que cada
 * librería pasa su carpeta: `...posAsyncSafetyConfig(import.meta.dirname)`.
 * Las pruebas quedan fuera: no tienen tsconfig.lib.json.
 */
export function posAsyncSafetyConfig(libDir) {
  return [
    {
      files: ['src/**/*.ts'],
      ignores: ['src/**/*.spec.ts', 'src/**/*.test.ts', 'src/testing/**'],
      languageOptions: {
        parserOptions: {
          project: ['./tsconfig.lib.json'],
          tsconfigRootDir: libDir,
        },
      },
      rules: {
        '@typescript-eslint/no-floating-promises': 'error',
        '@typescript-eslint/no-misused-promises': 'error',
      },
    },
  ];
}

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: [
      '**/dist',
      '**/out-tsc',
      'apps/*/android',
      'apps/*/ios',
      '**/vitest.config.*.timestamp*',
    ],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      // Tags (ver docs/arquitectura.md §1):
      // - scope:*    a qué app pertenece el código (shared lo usan todas).
      // - type:*     capa: app > feature > ui | data-access > domain > util.
      // - platform:* runtime: agnostic (TS puro, corre en caja y backend), angular, node,
      //   capacitor (WebView de la caja Android).
      // - domain:fiscal marca el código fiscal de Colombia (libs/shared/fiscal-co).
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$'],
          depConstraints: [
            {
              sourceTag: 'scope:shared',
              onlyDependOnLibsWithTags: ['scope:shared'],
            },
            {
              sourceTag: 'scope:pos',
              onlyDependOnLibsWithTags: ['scope:pos', 'scope:shared'],
            },
            {
              sourceTag: 'scope:backend',
              onlyDependOnLibsWithTags: ['scope:backend', 'scope:shared'],
            },
            {
              sourceTag: 'scope:admin',
              onlyDependOnLibsWithTags: ['scope:admin', 'scope:shared'],
            },
            {
              // app-public y app-movil no importan fiscal-co ni pos/*.
              sourceTag: 'scope:public',
              onlyDependOnLibsWithTags: ['scope:public', 'scope:shared'],
              notDependOnLibsWithTags: ['domain:fiscal', 'scope:pos'],
            },
            {
              sourceTag: 'scope:movil',
              onlyDependOnLibsWithTags: ['scope:movil', 'scope:shared'],
              notDependOnLibsWithTags: ['domain:fiscal', 'scope:pos'],
            },
            // Capas.
            {
              sourceTag: 'type:feature',
              onlyDependOnLibsWithTags: [
                'type:feature',
                'type:ui',
                'type:data-access',
                'type:domain',
                'type:util',
              ],
            },
            {
              sourceTag: 'type:ui',
              onlyDependOnLibsWithTags: ['type:ui', 'type:domain', 'type:util'],
            },
            {
              sourceTag: 'type:data-access',
              onlyDependOnLibsWithTags: [
                'type:data-access',
                'type:domain',
                'type:util',
              ],
            },
            {
              sourceTag: 'type:domain',
              onlyDependOnLibsWithTags: ['type:domain', 'type:util'],
            },
            {
              sourceTag: 'type:util',
              onlyDependOnLibsWithTags: ['type:util'],
            },
            // Runtime. El código agnostic corre igual en la caja y en el
            // backend: no puede depender de frameworks, Node ni drivers.
            {
              sourceTag: 'platform:agnostic',
              onlyDependOnLibsWithTags: ['platform:agnostic'],
              bannedExternalImports: [
                '@angular/*',
                '@ionic/*',
                '@capacitor/*',
                '@capacitor-community/*',
                '@nestjs/*',
                '@prisma/*',
                'rxjs',
                'electron',
                'better-sqlite3',
                'node:*',
                'fs',
                'path',
                'crypto',
                'os',
                'buffer',
              ],
            },
            {
              sourceTag: 'platform:angular',
              notDependOnLibsWithTags: ['platform:node'],
            },
            {
              sourceTag: 'platform:node',
              notDependOnLibsWithTags: [
                'platform:angular',
                'platform:capacitor',
              ],
            },
            // Capacitor (caja Android): corre en el WebView, junto a Angular,
            // pero no depende de él; Node y Electron no lo cargan.
            {
              sourceTag: 'platform:capacitor',
              notDependOnLibsWithTags: ['platform:node', 'platform:angular'],
              bannedExternalImports: [
                '@angular/*',
                '@nestjs/*',
                '@prisma/*',
                'electron',
                'better-sqlite3',
                'better-sqlite3-multiple-ciphers',
              ],
            },
          ],
        },
      ],
    },
  },
  {
    // Los puntos de entrada `/testing` de las librerías (p. ej.
    // `@mt-pos/pos-hardware/testing`, `@mt-pos/pos-local-db/testing`) traen
    // ayudantes de prueba: el decodificador ESC/POS, SQLite de Node... No
    // pueden llegar al código que se empaqueta en la caja o en el backend.
    // Solo los importan las pruebas, los `test-setup.ts` de Vitest, otros
    // ayudantes de `src/testing` y las herramientas de `tools/` (p. ej. la
    // impresora virtual). `tools/` no es un proyecto de Nx: el CI no lo
    // lintea; la exclusión cuenta al correr ESLint desde la raíz.
    // Se usa la versión de typescript-eslint para no pisar el
    // `no-restricted-imports` de `agnosticPlatformConfig`: en flat config, la
    // última configuración de una regla reemplaza a las anteriores.
    files: ['**/*.ts', '**/*.tsx', '**/*.cts', '**/*.mts'],
    ignores: [
      '**/*.spec.ts',
      '**/*.test.ts',
      '**/test-setup.ts',
      '**/src/testing/**',
      'tools/**',
    ],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              // Alias (`@mt-pos/<lib>/testing`) e imports relativos (`../testing`).
              regex: '^(@mt-pos/[^/]+|\\.{1,2}(/\\.\\.)*)/testing(/|$)',
              message:
                'Los ayudantes de `/testing` son solo para pruebas y tools/; no se empaquetan con la app.',
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      '**/*.ts',
      '**/*.tsx',
      '**/*.cts',
      '**/*.mts',
      '**/*.js',
      '**/*.jsx',
      '**/*.cjs',
      '**/*.mjs',
    ],
    // Override or add rules here
    rules: {},
  },
];
