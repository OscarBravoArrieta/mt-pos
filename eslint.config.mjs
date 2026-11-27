import nx from '@nx/eslint-plugin';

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
      // - platform:* runtime: agnostic (TS puro, corre en caja y backend), angular, node.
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
              notDependOnLibsWithTags: ['platform:angular'],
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
