# Configuración inicial del monorrepo

Registro del arranque del monorrepo Nx del POS (20 de noviembre de 2026, con el cierre del 23 de noviembre). Cubre la instalación de dependencias, la creación de las aplicaciones de la sección 1 de [`arquitectura.md`](arquitectura.md), la ubicación de los esquemas de datos y las decisiones tomadas en el camino. No incluye módulos de negocio.

## Resultado

| Verificación | Estado |
| --- | --- |
| `build` en los 9 proyectos | Pasa |
| `lint` en los 9 proyectos | Pasa |
| `test` en los 9 proyectos | Pasa (Vitest) |
| `prisma validate` en los esquemas tenant y control-plane | Ambos válidos |
| `app-backend` arranca y responde en `/api` | Verificado |

## Versiones fijadas

Verificadas en npm el 20 de noviembre de 2026. Todas van exactas en `package.json`, sin `^` ni `~`.

| Pieza | Versión | Motivo de la elección |
| --- | --- | --- |
| Nx (`nx`, `@nx/*`) | 24.0.6 | Última estable |
| NestJS (`@nestjs/core`, `common`, `platform-express`, `testing`) | 12.6.0 | Última estable; supera el ^12.5 del documento de arquitectura |
| `@nestjs/graphql`, `@nestjs/apollo` | 14.2.1 | Última estable compatible con Nest 12 |
| `@apollo/server` | 5.5.2 | Última estable |
| `graphql` | 16.15.0 | Apollo Server 5 exige `^16.11`; la 17 no es compatible |
| Angular (`@angular/*`, `@angular-devkit/*`, `@schematics/angular`) | 22.2.7 / 22.2.8 | La 22.3.0 existe, pero rompe Nx 24.0.6 (ver [Decisiones](#decisiones-tomadas)) |
| Prisma (`prisma`, `@prisma/client`, `@prisma/adapter-pg`) | 7.10.1 | El tag `latest` de npm apunta a `8.0.0-rc.34` (release candidate); además `@casl/prisma` solo admite Prisma ≤ 7 |
| TypeScript | 6.0.3 | Angular 22 exige `>=6.0 <6.1`; TypeScript 7 no es compatible |
| `@casl/ability` / `@casl/prisma` | 7.1.3 / 2.2.0 | Última estable |
| `nestjs-cls` | 7.0.2 | Última estable |
| Express | 5.3.0 | Lo exige `@nestjs/platform-express` 12 |
| Electron | 45.4.1 | Última estable |
| Capacitor (`core`, `cli`, `android`) | 8.6.2 | Última estable |
| Ionic (`@ionic/angular`) / `ionicons` | 9.0.13 / 8.1.1 | Última estable |
| Tailwind (`tailwindcss`, `@tailwindcss/postcss`) | 4.3.5 | Última estable |
| Vitest / Vite | 4.1.12 / 8.3.5 | Vite alineado con la versión que fija `@angular/build` para no duplicarlo. Se probó Vitest 5.1.1, pero el runner de Analog solo admite Vitest 4 |
| `@analogjs/vite-plugin-angular`, `@analogjs/vitest-angular` | 2.7.5 | Runner de pruebas de las apps Angular (ver [Decisiones](#decisiones-tomadas)) |
| `@vitest/coverage-v8`, `@vitest/ui` | 4.1.12 | Cobertura e interfaz de Vitest, agregadas por el generador de Nx |
| jsdom | 27.4.0 | Entorno DOM de las pruebas Angular |
| Node.js | 26.2.0 | Instalado en la máquina; cumple el mínimo de NestJS 12 y Prisma 7. Ya existe Node 26.13.1 LTS, instalado con nvm pero sin activar |

### Scripts de instalación aprobados

npm 12 bloquea los scripts de instalación por defecto. Se aprobaron en `allowScripts` de `package.json` solo los necesarios para el workspace: `nx`, `@swc/core`, `@parcel/watcher`, `esbuild`, `lmdb`, `msgpackr-extract`, `prisma`, `@prisma/engines` y `@apollo/protobufjs`.

## Proyectos creados

| Proyecto | Ruta | Tipo | Tags | Contenido |
| --- | --- | --- | --- | --- |
| `app-backend` | `apps/app-backend` | NestJS 12 (webpack) | `scope:backend`, `type:app` | Aplicación base con `AppController`; dependencias de GraphQL, Prisma, CASL y `nestjs-cls` instaladas, sin conectar |
| `app-pos` | `apps/app-pos` | Angular standalone, zoneless | `scope:pos`, `type:app` | Shell con `router-outlet`; prefijo `pos` |
| `app-pos-desktop` | `apps/app-pos-desktop` | Electron (esbuild) | `scope:pos`, `type:app` | `main.ts` y `preload.ts`; carga `app-pos` |
| `app-pos-mobile` | `apps/app-pos-mobile` | Capacitor | `scope:pos`, `type:app` | `capacitor.config.ts` y plataforma Android agregada |
| `app-admin` | `apps/app-admin` | Angular standalone + Tailwind 4 | `scope:admin`, `type:app` | Shell; prefijo `adm` |
| `app-public` | `apps/app-public` | Angular standalone + SSR + Tailwind 4 | `scope:public`, `type:app` | Shell con servidor Express; prefijo `pub` |
| `app-movil` | `apps/app-movil` | Angular + Ionic + Capacitor | `scope:movil`, `type:app` | Shell con `ion-app`; prefijo `mov` |
| `backend-tenancy` | `libs/backend/tenancy` | Librería TS (no compilable) | `scope:backend`, `type:data-access` | Aloja los esquemas Prisma; alias `@mt-pos/backend-tenancy` |
| `pos-local-db` | `libs/pos/local-db` | Librería TS (no compilable) | `scope:pos`, `type:data-access` | Aloja las tablas locales de la caja; alias `@mt-pos/pos-local-db` |

Las páginas de bienvenida de Nx se reemplazaron por shells mínimos con su prueba unitaria.

### Detalles de los envoltorios de la caja

**`app-pos-desktop` (Electron).**

- El target `build` empaqueta `main.ts` y `preload.ts` con esbuild en formato CommonJS, con `electron` como externo.
- La ventana usa `contextIsolation: true`, `sandbox: true` y `nodeIntegration: false`.
- En desarrollo, `serve` levanta `app-pos` y abre Electron contra `http://localhost:4200` (variable `POS_DEV_SERVER_URL`).
- Sin esa variable, carga `dist/apps/app-pos/browser/index.html`. El empaquetado del instalador y el protocolo propio para servir el shell quedan para la prueba de concepto.
- El `preload` aún no expone nada. Ahí irá el puente hacia el adaptador de escritorio de `HardwarePort`.

**`app-pos-mobile` (Capacitor).**

- No tiene código Angular propio. `webDir` apunta a `dist/apps/app-pos/browser`.
- Targets: `cap-sync` (compila `app-pos` y ejecuta `cap sync android`) y `cap-open` (abre Android Studio). No se llaman `sync` y `open` porque `nx sync` es un comando propio de Nx.
- La carpeta `android/` ya está creada. Su `.gitignore` excluye los assets web copiados.

## Esquemas de datos

Los tres archivos se copiaron desde Descargas. Se comprobó con SHA-256 que las copias son idénticas a los originales.

| Archivo original | Ubicación en el repo | Contenido |
| --- | --- | --- |
| `schema.prisma` | `libs/backend/tenancy/prisma/tenant/schema.prisma` | Base de cada cliente (1.541 líneas) |
| `schema(1).prisma` | `libs/backend/tenancy/prisma/control-plane/schema.prisma` | Plano de control (235 líneas) |
| `local-sync.sql` | `libs/pos/local-db/migrations/local-sync.sql` | Tablas propias de la caja: outbox y demás (109 líneas) |

Validación con Prisma 7.10.1:

```
npx prisma validate --schema libs/backend/tenancy/prisma/tenant/schema.prisma
The schema at libs\backend\tenancy\prisma\tenant\schema.prisma is valid 🚀

npx prisma validate --schema libs/backend/tenancy/prisma/control-plane/schema.prisma
The schema at libs\backend\tenancy\prisma\control-plane\schema.prisma is valid 🚀
```

El 23 de noviembre se corrigió la ruta `output` del generador en ambos esquemas: pasó de `../src/generated/...` a `../../src/generated/...`. Antes, el cliente se generaba dentro de `prisma/src/`; ahora `prisma generate` lo escribe en `libs/backend/tenancy/src/generated/tenant` y `.../control-plane`, carpetas que excluye el `.gitignore`.

Los esquemas no declaran `url` en el `datasource`, como corresponde a Prisma 7. Todavía no existe `prisma.config.ts`; habrá que crearlo antes de ejecutar migraciones.

## Límites entre módulos

En [`eslint.config.mjs`](../eslint.config.mjs), `@nx/enforce-module-boundaries` aplica estas restricciones:

| Origen | Puede depender de | Prohibido |
| --- | --- | --- |
| `scope:shared` | `scope:shared` | — |
| `scope:pos` | `scope:pos`, `scope:shared` | — |
| `scope:backend` | `scope:backend`, `scope:shared` | — |
| `scope:admin` | `scope:admin`, `scope:shared` | — |
| `scope:public` | `scope:public`, `scope:shared` | `domain:fiscal`, `scope:pos` |
| `scope:movil` | `scope:movil`, `scope:shared` | `domain:fiscal`, `scope:pos` |

Cuando se cree `libs/shared/fiscal-co`, debe llevar los tags `scope:shared` y `domain:fiscal`.

## Decisiones tomadas

Estas decisiones no estaban en `arquitectura.md`. Conviene confirmarlas.

1. **Workspace con path aliases en lugar de project references.** El repositorio inicial venía configurado con TypeScript project references y workspaces de npm, y el generador de Angular lo rechaza porque Angular no soporta esa configuración. Por eso se eliminó `workspaces` de `package.json` y el `tsconfig.json` raíz, y se dejaron los alias en `tsconfig.base.json`, con `moduleResolution: bundler` y sin `baseUrl`, que TS 6 depreca. Se mantiene un solo `package.json` en la raíz: se borraron los `package.json` por proyecto que generaba Nx, y el backend genera el suyo en `dist` con `generatePackageJson`.
2. **Angular en 22.2.x y no en 22.3.0.** Angular 22.3 agregó un mapa `exports` a `@angular-devkit/architect` que ya no expone `node/index.js`, y Nx 24.0.6 importa esa ruta. Solo la beta 24.1 de Nx lo resolvería. Se subirá a 22.3 cuando Nx 24.1 sea estable.
3. **Vitest como único runner de pruebas; se retiró Jest.** NestJS 12 se publica solo en ESM y usa `import.meta`, así que Jest en CommonJS no puede cargarlo. El template oficial de NestJS 12 también usa Vitest.
   - Backend y librerías: `vitest.config.mts` en cada proyecto.
   - Apps Angular: runner de Analog (`@analogjs/vitest-angular`), con `vite.config.mts` y `src/test-setup.ts` en cada app. Lo generó `@nx/vitest:configuration --uiFramework=angular`.
   - En ambos casos, el plugin `@nx/vitest` infiere el target `test`, y la raíz tiene un `vitest.config.mts` que agrupa todos los proyectos.
4. **Se quitó `@nx/nest`.** Su versión estable declara `@nestjs/common <12`. Solo aporta generadores y ningún target del backend lo usa: el build es con `@nx/webpack` y el serve con `@nx/js`. Las librerías de backend se generan con `@nx/js:library`.
5. **Prisma con `@prisma/adapter-pg`** para conectar a Neon con la cadena *pooled* desde un servidor de larga vida. La alternativa es `@prisma/adapter-neon`; se decide en la prueba de concepto de Neon.
6. **Rutas de `app-public` adaptadas a Express 5.** El `server.ts` generado usaba `'/**'`, que path-to-regexp 8 rechaza, y ahora usa un middleware sin ruta. Express 5 es obligatorio porque lo exige Nest 12.
7. **`appId` provisionales de Capacitor:** `co.mtpos.pos` (caja) y `co.mtpos.tienda` (app-movil). Se cambian al definir el dominio de la marca.
8. **Prefijo de alias de importación `@mt-pos/`**, por ejemplo `@mt-pos/backend-tenancy`.
9. **Sin pruebas e2e por ahora.** Las apps se generaron con `--e2eTestRunner=none`.
10. **Raíz de Vite con la unidad en mayúscula (Windows).** Los tests de Angular fallaban por la variable `NX_WORKSPACE_ROOT_PATH=c:\projects\nx\mt-pos`, que el editor (VS Code con Nx Console) define con la unidad en minúscula. Nx la usa como raíz del workspace, y Vite termina cargando los mismos módulos dos veces: una con `c:` y otra con `C:`. Los síntomas eran `Vitest failed to find the runner` con el builder oficial y `Need to call TestBed.initTestEnvironment() first` con Analog.
   - Arreglo: cada `vite.config.mts` y `vitest.config.mts` usa `root: import.meta.dirname.replace(/^[a-z]:/, (d) => d.toUpperCase())`.
   - Por qué Analog y no el builder oficial `@angular/build:unit-test`: el builder oficial también pasa cuando la raíz está en mayúscula, pero toma la raíz de Nx, así que no se puede corregir desde el repo; habría que cambiar la variable en cada máquina. Con Analog la corrección vive en el repo y funciona en cualquier proceso lanzado desde VS Code (Nx Console, Claude Code, hooks).
   - Se descartaron como causa: la versión de Node (falla igual con 24.22.3 y 26.13.1), Vitest 5 y jsdom 30. En Linux (CI) el problema no existe.

## Pendientes

- **Node.js.** La máquina usa 26.2.0 y ya existe 26.13.1 LTS, instalada con nvm pero sin activar. Conviene activarla y fijarla en `.nvmrc` y en `engines`.
- **Identidad corporativa.** `docs/MANUAL CORPORATIVO.pdf` trae el logo y la paleta. Será la base de colores de las plantillas HTML y del tema Tailwind de `shared/ui`.
- **TailAdmin.** Tailwind 4 está configurado en `app-admin` y `app-public`, pero la plantilla TailAdmin no se distribuye por npm y hay que incorporarla a mano.
- **`prisma.config.ts`** para las URLs de migración (Prisma 7).
- **Librerías restantes de la sección 1:** `shared/*`, `pos/sync`, `pos/hardware`, `backend/authz`. Se crean cuando las pidan las pruebas de concepto.
- **Librería decimal y generador de UUIDv7.** No se instalaron; hay que elegirlas.
- **Plataforma Android de `app-movil`.** Se agrega en la fase 3.
- **Advertencias de `npm audit`.** Quedan vulnerabilidades moderadas en dependencias transitivas, sin revisar.

## Comandos

```bash
npm ci                                   # instalar
npx nx run-many -t build lint test       # verificar todo
npx nx affected -t test                  # probar lo afectado
npx nx serve app-backend                 # backend en http://localhost:3000/api
npx nx serve app-pos                     # caja en el navegador
npx nx serve app-pos-desktop             # caja en Electron
npx nx run app-pos-mobile:cap-sync       # compilar y sincronizar Android
npx nx run app-pos-mobile:cap-open       # abrir Android Studio
npx prisma validate --schema libs/backend/tenancy/prisma/tenant/schema.prisma
npx prisma validate --schema libs/backend/tenancy/prisma/control-plane/schema.prisma
```

Estos comandos también quedaron en la sección «Comandos» de `CLAUDE.md`.
