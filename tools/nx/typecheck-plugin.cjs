// @ts-check
/**
 * Plugin local de Nx: agrega el target `typecheck` a cada proyecto con
 * `tsconfig.lib.json`, `tsconfig.app.json` o `tsconfig.spec.json`. Corre
 * `tsc -p <tsconfig> --noEmit` por cada uno, en orden.
 *
 * Por qué: Vitest no verifica tipos y las librerías no tienen `build`, así que
 * un error de tipos en una librería o en sus pruebas pasaba el CI. No se usa
 * `@nx/js/typescript` porque exige project references, que Angular no admite
 * (CLAUDE.md, «Comandos»).
 *
 * También crea un proyecto por cada herramienta (`tools/<nombre>/tsconfig.json`,
 * proyecto `tools-<nombre>`) con su `typecheck`, para que `nx affected` lo
 * corra cuando cambia una librería que la herramienta importa.
 */
const { existsSync } = require('node:fs');
const { dirname, join } = require('node:path');

const PROJECT_TSCONFIGS = [
  'tsconfig.lib.json',
  'tsconfig.app.json',
  'tsconfig.spec.json',
];

/**
 * @param {string[]} tsconfigs rutas relativas a la raíz del proyecto
 * @returns {import('nx/src/config/workspace-json-project-json').TargetConfiguration}
 */
function typecheckTarget(tsconfigs) {
  return {
    executor: 'nx:run-commands',
    cache: true,
    // El cliente Prisma generado (backend-tenancy/src/generated) no está en git:
    // sin esta dependencia, el typecheck de backend-tenancy y de lo que la
    // importa solo pasa si otra tarea lo generó antes. Nx ignora el target en
    // los proyectos que no lo tienen.
    dependsOn: ['prisma-generate', '^prisma-generate'],
    inputs: [
      'default',
      '^production',
      '{workspaceRoot}/tsconfig.base.json',
      { externalDependencies: ['typescript'] },
    ],
    outputs: [],
    options: {
      cwd: '{projectRoot}',
      commands: tsconfigs.map((file) => `tsc -p ${file} --noEmit`),
      parallel: false,
    },
    metadata: {
      description: 'Verifica los tipos con tsc (sin emitir).',
      technologies: ['typescript'],
    },
  };
}

/**
 * Proyecto de `apps/` o `libs/` (por su `project.json`) o herramienta (por su
 * `tsconfig.json` en `tools/<nombre>/`).
 * @type {import('nx/src/project-graph/plugins/public-api').CreateNodes}
 */
const createNodes = [
  '{{apps,libs}/**/project.json,tools/*/tsconfig.json}',
  (files, _options, context) =>
    files.flatMap((file) => {
      const root = dirname(file);
      if (file.startsWith('tools/')) {
        return [
          [
            file,
            {
              projects: {
                [root]: {
                  name: `tools-${root.split('/').pop()}`,
                  tags: ['type:tool'],
                  targets: { typecheck: typecheckTarget(['tsconfig.json']) },
                },
              },
            },
          ],
        ];
      }
      const tsconfigs = PROJECT_TSCONFIGS.filter((name) =>
        existsSync(join(context.workspaceRoot, root, name)),
      );
      if (tsconfigs.length === 0) return [];
      return [
        [
          file,
          {
            projects: {
              [root]: { targets: { typecheck: typecheckTarget(tsconfigs) } },
            },
          },
        ],
      ];
    }),
];

module.exports = { name: 'mt-pos-typecheck', createNodes };
