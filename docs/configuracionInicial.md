# Configuración inicial del monorrepo

Registro del arranque del monorrepo Nx del POS (20 de noviembre de 2026, con el cierre del 23 de noviembre). Cubre la instalación de dependencias, la creación de las aplicaciones de la sección 1 de [`arquitectura.md`](arquitectura.md), la ubicación de los esquemas de datos y las decisiones tomadas en el camino. No incluye módulos de negocio.

## Resultado

| Verificación                                             | Estado        |
| -------------------------------------------------------- | ------------- |
| `build` en los 10 proyectos                              | Pasa          |
| `lint` en los 10 proyectos                               | Pasa          |
| `test` en los 10 proyectos                               | Pasa (Vitest) |
| `prisma validate` en los esquemas tenant y control-plane | Ambos válidos |
| `app-backend` arranca y responde en `/api`               | Verificado    |

## Versiones fijadas

Verificadas en npm el 20 de noviembre de 2026. Todas van exactas en `package.json`, sin `^` ni `~`.

| Pieza                                                              | Versión         | Motivo de la elección                                                                                                                           |
| ------------------------------------------------------------------ | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Nx (`nx`, `@nx/*`)                                                 | 24.0.6          | Última estable                                                                                                                                  |
| NestJS (`@nestjs/core`, `common`, `platform-express`, `testing`)   | 12.6.0          | Última estable; supera el ^12.5 del documento de arquitectura                                                                                   |
| `@nestjs/graphql`, `@nestjs/apollo`                                | 14.2.1          | Última estable compatible con Nest 12                                                                                                           |
| `@apollo/server`                                                   | 5.5.2           | Última estable                                                                                                                                  |
| `graphql`                                                          | 16.15.0         | Apollo Server 5 exige `^16.11`; la 17 no es compatible                                                                                          |
| Angular (`@angular/*`, `@angular-devkit/*`, `@schematics/angular`) | 22.2.7 / 22.2.8 | La 22.3.0 existe, pero rompe Nx 24.0.6 (ver [Decisiones](#decisiones-tomadas))                                                                  |
| Prisma (`prisma`, `@prisma/client`, `@prisma/adapter-pg`)          | 7.10.1          | El tag `latest` de npm apunta a `8.0.0-rc.34` (release candidate); además `@casl/prisma` solo admite Prisma ≤ 7                                 |
| TypeScript                                                         | 6.0.3           | Angular 22 exige `>=6.0 <6.1`; TypeScript 7 no es compatible                                                                                    |
| `@casl/ability` / `@casl/prisma`                                   | 7.1.3 / 2.2.0   | Última estable                                                                                                                                  |
| `nestjs-cls`                                                       | 7.0.2           | Última estable                                                                                                                                  |
| Express                                                            | 5.3.0           | Lo exige `@nestjs/platform-express` 12                                                                                                          |
| Electron                                                           | 45.4.1          | Última estable                                                                                                                                  |
| Capacitor (`core`, `cli`, `android`)                               | 9.2.0           | Última estable. Migrado de 8.6.2 el 15 dic 2026 a mano (guía oficial): `cap migrate` no corre en el monorrepo                                   |
| `@capacitor-community/sqlite`                                      | 9.0.0           | Base local cifrada (SQLCipher) de la caja Android                                                                                               |
| `capacitor-secure-storage-plugin`                                  | 0.15.0          | Credencial de la caja en el Android Keystore                                                                                                    |
| Ionic (`@ionic/angular`) / `ionicons`                              | 9.0.13 / 8.1.1  | Última estable                                                                                                                                  |
| Tailwind (`tailwindcss`, `@tailwindcss/postcss`)                   | 4.3.5           | Última estable                                                                                                                                  |
| Vitest / Vite                                                      | 4.1.12 / 8.3.5  | Vite alineado con la versión que fija `@angular/build` para no duplicarlo. Se probó Vitest 5.1.1, pero el runner de Analog solo admite Vitest 4 |
| `@analogjs/vite-plugin-angular`, `@analogjs/vitest-angular`        | 2.7.5           | Runner de pruebas de las apps Angular (ver [Decisiones](#decisiones-tomadas))                                                                   |
| `@vitest/coverage-v8`, `@vitest/ui`                                | 4.1.12          | Cobertura e interfaz de Vitest, agregadas por el generador de Nx                                                                                |
| jsdom                                                              | 27.4.0          | Entorno DOM de las pruebas Angular                                                                                                              |
| Node.js                                                            | 26.2.0          | Instalado en la máquina; cumple el mínimo de NestJS 12 y Prisma 7. Ya existe Node 26.13.1 LTS, instalado con nvm pero sin activar               |

### Scripts de instalación aprobados

npm 12 bloquea los scripts de instalación por defecto. Se aprobaron en `allowScripts` de `package.json` solo los necesarios para el workspace: `nx`, `@swc/core`, `@parcel/watcher`, `esbuild`, `lmdb`, `msgpackr-extract`, `prisma`, `@prisma/engines` y `@apollo/protobufjs`.

## Proyectos creados

| Proyecto          | Ruta                   | Tipo                                  | Tags                                | Contenido                                                                                                          |
| ----------------- | ---------------------- | ------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `app-backend`     | `apps/app-backend`     | NestJS 12 (webpack)                   | `scope:backend`, `type:app`         | Aplicación base con `AppController`; dependencias de GraphQL, Prisma, CASL y `nestjs-cls` instaladas, sin conectar |
| `app-pos`         | `apps/app-pos`         | Angular standalone, zoneless          | `scope:pos`, `type:app`             | Shell con `router-outlet`; prefijo `pos`                                                                           |
| `app-pos-desktop` | `apps/app-pos-desktop` | Electron (esbuild)                    | `scope:pos`, `type:app`             | `main.ts` y `preload.ts`; carga `app-pos`                                                                          |
| `app-pos-mobile`  | `apps/app-pos-mobile`  | Capacitor                             | `scope:pos`, `type:app`             | `capacitor.config.ts` y plataforma Android agregada                                                                |
| `app-admin`       | `apps/app-admin`       | Angular standalone + Tailwind 4       | `scope:admin`, `type:app`           | Shell; prefijo `adm`                                                                                               |
| `app-public`      | `apps/app-public`      | Angular standalone + SSR + Tailwind 4 | `scope:public`, `type:app`          | Shell con servidor Express; prefijo `pub`                                                                          |
| `app-movil`       | `apps/app-movil`       | Angular + Ionic + Capacitor           | `scope:movil`, `type:app`           | Shell con `ion-app`; prefijo `mov`                                                                                 |
| `backend-tenancy` | `libs/backend/tenancy` | Librería TS (no compilable)           | `scope:backend`, `type:data-access` | Aloja los esquemas Prisma; alias `@mt-pos/backend-tenancy`                                                         |
| `pos-local-db`    | `libs/pos/local-db`    | Librería TS (no compilable)           | `scope:pos`, `type:data-access`     | Aloja las tablas locales de la caja; alias `@mt-pos/pos-local-db`                                                  |
| `shared-ui`       | `libs/shared/ui`       | Librería Angular (no compilable)      | `scope:shared`, `type:ui`           | Identidad de marca: logotipos, tokens de Tailwind y el componente `ui-brand-logo`; alias `@mt-pos/shared-ui`       |

Las páginas de bienvenida de Nx se reemplazaron por shells mínimos con su prueba unitaria.

### Detalles de los envoltorios de la caja

**`app-pos-desktop` (Electron).**

- El target `build` empaqueta `main.ts` y `preload.ts` con esbuild en formato CommonJS, con `electron` como externo.
- La ventana usa `contextIsolation: true`, `sandbox: true` y `nodeIntegration: false`.
- En desarrollo, `serve` levanta `app-pos` y abre Electron contra `http://localhost:4200` (variable `POS_DEV_SERVER_URL`).
- Sin esa variable, carga `dist/apps/app-pos/browser/index.html`. El empaquetado del instalador y el protocolo propio para servir el shell quedan para la prueba de concepto.
- El `preload` expone dos puentes con `contextBridge`: el de hardware (`HardwarePort`) y el de sync (`mtPosSync`: estado y emparejamiento).
- El proceso principal corre el sync con la base local cifrada en la carpeta de datos de la caja. Para sincronizar en desarrollo, defina `POS_BACKEND_URL` (p. ej. `http://localhost:3000/api/graphql`); sin ella la caja vende y avisa que falta el servidor. La caja instalada lee `backend.json` en su carpeta de datos (ver `docs/specs/dispositivos.md`, punto 6).

**`app-pos-mobile` (Capacitor).**

- No tiene código Angular propio. `webDir` apunta a `dist/apps/app-pos-mobile-web/browser`, la salida de `nx build app-pos -c mobile` (o `mobile-development`). Esas configuraciones reemplazan `apps/app-pos/src/platform/platform-init.ts` por el arranque de Android (`libs/pos/mobile-runtime`) y copian las migraciones locales a `local-db-migrations/`.
- Targets: `cap-sync` (compila `app-pos` para móvil y ejecuta `cap sync android`; `:development` para el build de desarrollo), `apk` (APK de depuración con Gradle) y `cap-open` (abre Android Studio). No se llaman `sync` y `open` porque `nx sync` es un comando propio de Nx.
- Requisitos, builds y pendientes en `apps/app-pos-mobile/README.md`.
- La carpeta `android/` ya está creada. Su `.gitignore` excluye los assets web copiados.

## Esquemas de datos

Los tres archivos se copiaron desde Descargas. Se comprobó con SHA-256 que las copias son idénticas a los originales.

| Archivo original   | Ubicación en el repo                                      | Contenido                                              |
| ------------------ | --------------------------------------------------------- | ------------------------------------------------------ |
| `schema.prisma`    | `libs/backend/tenancy/prisma/tenant/schema.prisma`        | Base de cada cliente (1.541 líneas)                    |
| `schema(1).prisma` | `libs/backend/tenancy/prisma/control-plane/schema.prisma` | Plano de control (235 líneas)                          |
| `local-sync.sql`   | `libs/pos/local-db/migrations/local-sync.sql`             | Tablas propias de la caja: outbox y demás (109 líneas) |

Validación con Prisma 7.10.1:

```
npx prisma validate --schema libs/backend/tenancy/prisma/tenant/schema.prisma
The schema at libs\backend\tenancy\prisma\tenant\schema.prisma is valid 🚀

npx prisma validate --schema libs/backend/tenancy/prisma/control-plane/schema.prisma
The schema at libs\backend\tenancy\prisma\control-plane\schema.prisma is valid 🚀
```

El 23 de noviembre se corrigió la ruta `output` del generador en ambos esquemas: pasó de `../src/generated/...` a `../../src/generated/...`. Antes, el cliente se generaba dentro de `prisma/src/`; ahora `prisma generate` lo escribe en `libs/backend/tenancy/src/generated/tenant` y `.../control-plane`, carpetas que excluye el `.gitignore`.

Los esquemas no declaran `url` en el `datasource`, como corresponde a Prisma 7. Todavía no existe `prisma.config.ts`; habrá que crearlo antes de ejecutar migraciones.

## Identidad corporativa

Del Manual de Identidad Corporativa de Marjo Technology S.A.S. (PDF de 216 MB, 18 páginas) se extrajo lo que usa el código. El PDF queda fuera del repositorio y está en `.gitignore`. Su peso viene de las fotos de las páginas de aplicaciones; el logotipo es vectorial.

- **Logotipo:** se exportó a SVG desde los vectores del manual (página «Construcción y aplicación»), con el texto convertido en trazos. Hay dos formas, principal e isotipo, con cuatro variaciones cada una: color, blanco, negro y gris. También hay PNG a color de 1024 px. Todo está en `libs/shared/ui/src/assets/brand`, ocupa unos 180 KB, y las cuatro apps Angular lo publican en `/brand`.
- **Tokens de Tailwind 4:** en `libs/shared/ui/src/styles/brand.css`, con los colores (`#42A3B1` azul, `#211915` negro, `#3D3D3D` gris) y las tipografías del manual. `app-admin` y `app-public` los importan; está verificado que Tailwind genera clases como `bg-brand-primary`.
- **Componente `ui-brand-logo`:** recibe la forma y la variación, y aplica el ancho mínimo del manual (130 px el principal, 100 px el isotipo).
- **Contraste:** el azul sobre blanco da 2.96:1, por debajo de WCAG AA. No sirve para texto sobre blanco ni para texto blanco sobre azul; sobre azul se usa `brand-dark` (5.85:1).
- **Sin plantillas HTML en el manual:** las páginas de «Aplicaciones» son fotos de maquetas (portátil, celular, tarjetas, hoja membretada). Las plantillas se construirán sobre estos tokens.

Las reglas de uso del logotipo (área de protección y usos no permitidos) están en `libs/shared/ui/README.md`.

### Íconos, tema oscuro/claro e i18n (27 de noviembre)

- **Íconos:** el script `tools/brand/generate-icons.mjs` (con `sharp` 0.35.5) genera los favicons, los íconos PWA/Apple y el ícono del lanzador de Android de `app-pos-mobile`, todos con el MT blanco sobre azul. Las cuatro apps Angular publican `favicon.ico`, `favicon.svg` y los íconos en la raíz, y cada una tiene su `manifest.webmanifest`. Los nombres son provisionales: «MT Caja», «MT Administración», «MT Tienda» y «MT Tienda móvil».
- **Tema oscuro/claro:** `theme.css`, `ThemeService` y el componente `<ui-theme-toggle>` viven en `shared-ui`. El botón está en el shell de `app-pos`, `app-admin`, `app-public` y `app-movil`; en `app-movil` también activa la paleta oscura de Ionic. `app-pos` ahora usa Tailwind con los tokens de marca. Se verificó en el navegador que el botón alterna el tema, que la elección se guarda y que el favicon carga.
- **i18n:** `@angular/localize` 22.2.7, con `es-CO` como idioma fuente, `lang="es-CO"` y el target `extract-i18n` en las cuatro apps. El primer texto marcado es `ui.theme.toggle`.
- **Skill `.claude/skills/aplicar-diseno-marca`:** guía paso a paso para aplicar todo lo anterior a cualquier app Angular nueva.

### TailAdmin (27 de noviembre)

- **Librería `libs/shared/tailadmin`** (`@mt-pos/shared-tailadmin`, tags `scope:shared`, `type:ui`, `platform:angular`). Contiene la base de TailAdmin Free Angular 1.3.1 (MIT) adaptada a la marca:
  - layout con sidebar y header, y menú configurable con `provideSidebarMenu`;
  - sesión del header con `provideUserSession`;
  - pantalla de ingreso, página 404 y 16 componentes UI.
  - Sin las páginas demo ni sus dependencias. Detalle en `libs/shared/tailadmin/README.md`.
- **`app-admin`:** layout completo, con «Inicio» provisional, `/ingresar` (solo el formulario, aún sin autenticación) y 404. El aviso de presupuesto inicial se subió a 750 kB: el bundle pesa 577 kB, 134 kB comprimido.
- **`app-public`:** solo los estilos de TailAdmin.
- **Escala `brand-25…950`:** derivada de `#42A3B1` en OKLCH con `tools/brand/brand-scale.mjs`. Es el segundo valor derivado del manual. Con ella:
  - el texto de marca en modo claro va en `brand-700`;
  - los botones primarios llevan texto oscuro, para cumplir WCAG AA.
- **Dependencias:** `@angular/cdk` 22.2.7, `@spartan-ng/brain` 1.6.3 (la del template; la 1.11.0 salió el mismo día y cambia su API), `clsx` 2.1.1, `tw-animate-css` 1.4.0 y `@fontsource-variable/outfit` 5.3.0 (Outfit autoalojada).
- **Verificación en el navegador:** se revisaron inicio (claro, oscuro y móvil), ingreso con validaciones en español y 404, sin errores de consola.

## Límites entre módulos

En [`eslint.config.mjs`](../eslint.config.mjs), `@nx/enforce-module-boundaries` aplica estas restricciones:

| Origen          | Puede depender de               | Prohibido                    |
| --------------- | ------------------------------- | ---------------------------- |
| `scope:shared`  | `scope:shared`                  | —                            |
| `scope:pos`     | `scope:pos`, `scope:shared`     | —                            |
| `scope:backend` | `scope:backend`, `scope:shared` | —                            |
| `scope:admin`   | `scope:admin`, `scope:shared`   | —                            |
| `scope:public`  | `scope:public`, `scope:shared`  | `domain:fiscal`, `scope:pos` |
| `scope:movil`   | `scope:movil`, `scope:shared`   | `domain:fiscal`, `scope:pos` |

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
5. **Prisma con `@prisma/adapter-pg`** para conectar a Neon con la cadena _pooled_ desde un servidor de larga vida. La alternativa es `@prisma/adapter-neon`; se decide en la prueba de concepto de Neon.
6. **Rutas de `app-public` adaptadas a Express 5.** El `server.ts` generado usaba `'/**'`, que path-to-regexp 8 rechaza, y ahora usa un middleware sin ruta. Express 5 es obligatorio porque lo exige Nest 12.
7. **`appId` provisionales de Capacitor:** `co.mtpos.pos` (caja) y `co.mtpos.tienda` (app-movil). Se cambian al definir el dominio de la marca.
8. **Prefijo de alias de importación `@mt-pos/`**, por ejemplo `@mt-pos/backend-tenancy`.
9. **Sin pruebas e2e por ahora.** Las apps se generaron con `--e2eTestRunner=none`.
10. **Raíz de Vite con la unidad en mayúscula (Windows).** Los tests de Angular fallaban por la variable `NX_WORKSPACE_ROOT_PATH=c:\projects\nx\mt-pos`, que el editor (VS Code con Nx Console) define con la unidad en minúscula. Nx la usa como raíz del workspace, y Vite termina cargando los mismos módulos dos veces: una con `c:` y otra con `C:`. Los síntomas eran `Vitest failed to find the runner` con el builder oficial y `Need to call TestBed.initTestEnvironment() first` con Analog.

- Arreglo: cada `vite.config.mts` y `vitest.config.mts` usa `root: import.meta.dirname.replace(/^[a-z]:/, (d) => d.toUpperCase())`.
- Por qué Analog y no el builder oficial `@angular/build:unit-test`: el builder oficial también pasa cuando la raíz está en mayúscula, pero toma la raíz de Nx, así que no se puede corregir desde el repo; habría que cambiar la variable en cada máquina. Con Analog la corrección vive en el repo y funciona en cualquier proceso lanzado desde VS Code (Nx Console, Claude Code, hooks).
- Se descartaron como causa: la versión de Node (falla igual con 24.22.3 y 26.13.1), Vitest 5 y jsdom 30. En Linux (CI) el problema no existe.

11. **CI sin Nx Cloud (28 de noviembre).** El workspace de Nx Cloud no se reclamó a tiempo y el CI fallaba con un 401. Se quitó `nxCloudId` de `nx.json`, y `.github/workflows/ci.yml` corre en GitHub Actions con Node 26:
    - `nx format:check`;
    - `prisma validate` de los dos esquemas;
    - `nx affected -t lint test typecheck build`, con la base calculada por `nrwl/nx-set-shas`.

    Prettier usa `endOfLine: "auto"` para que `format:check` no falle en Windows por CRLF. Si el equipo crece y el CI se vuelve lento, se puede reconectar Nx Cloud para la caché remota.

## Pendientes

- **Node.js:** fijado el 30 nov 2026 en 26.13.1 LTS (`.nvmrc`, `engines` de `package.json` y CI con `node-version-file`). En cada máquina: `nvm use 26.13.1`.
- **Fuentes de marca.** Acumin Variable Concept, Neuropolitical y Myriad Pro tienen licencia comercial. Hasta licenciarlas para web, se usan las fuentes del sistema.
- **Pantalla de arranque de Android.** El splash de `app-pos-mobile` sigue siendo el genérico de Capacitor.
- **Nombres de las apps.** Los nombres de los manifest y de los títulos son provisionales.
- **Autenticación de `app-admin`:** resuelta el 11 dic 2026 (ver `docs/specs/permisos.md`, «Login de app-admin» y «Permisos por rol»).
- **spartan 1.11.** Actualizar `@spartan-ng/brain` cuando la versión se estabilice; cambia su API.
- **`prisma.config.ts`** para las URLs de migración (Prisma 7).
- **Librerías restantes de la sección 1:** `pos/hardware`, `backend/authz`. Se crean cuando las pidan las pruebas de concepto.
  - Ya existen `shared-domain`, `shared-contracts`, `shared-tax`, `shared-fiscal-co` y `pos-sync` (ver `docs/configuracion-librerias.md`).
  - `shared-tax` tiene el motor de impuestos (ver `docs/specs/motor-impuestos.md`).
- **Generador de las tablas locales de la caja.** `local-sync.sql` dice que la copia local de las tablas del tenant se genera desde `schema.prisma`. Para la prueba offline se escribieron a mano tablas mínimas (`002-pos-sales.sql`: terminal, catálogo, medio de pago, venta, líneas y pagos; decidido el 1 dic 2026). El generador queda pendiente y las reemplazará cuando el modelo local crezca.
- **SQLCipher en la caja:** resuelto en Electron el 1 dic 2026. `better-sqlite3-multiple-ciphers` 13.2.0, binarios N-API precompilados, sin compilar nada; formato SQLCipher 4 y llave en `safeStorage` (`apps/app-pos-desktop/src/local-db`). Android resuelto el 15 dic 2026: `@capacitor-community/sqlite` 9.0.0 con SQLCipher, frase de paso aleatoria guardada por el plugin con el Keystore (`libs/pos/mobile-runtime`).
- ~~**Verificación de tipos de las librerías en CI.**~~ Resuelta el 17 dic 2026. El plugin local `tools/nx/typecheck-plugin.cjs` agrega el target `typecheck` (`tsc -p … --noEmit` sobre `tsconfig.lib.json`, `tsconfig.app.json` y `tsconfig.spec.json`) a cada proyecto que los tenga. También crea un proyecto `tools-<nombre>` por cada `tools/*/tsconfig.json`. El CI lo corre con `nx affected`. No se usa `@nx/js/typescript` porque exige project references. Al activarlo aparecieron 7 errores ocultos en pruebas de permisos (`ability.can` con `subject(…)`), que ahora usan `canOn()`. El 22 dic 2026 se agregó `dependsOn` a `prisma-generate` (propio y de las dependencias): el cliente Prisma generado no está en git y, sin él, el typecheck de `backend-tenancy`, de lo que la importa y de `tools-offline-poc` fallaba en el CI cuando nadie lo había generado antes.
- **Generador de UUIDv7:** resuelto el 30 nov 2026. `uuid` 14.0.3, envuelto en `newId()` de `shared-domain` (la única puerta a la librería).
- **Librería decimal:** resuelto. Se eligió `decimal.js` 10.6.0 (versión exacta), la misma que usa Prisma por dentro. La usa `shared-tax` con una configuración propia (`ROUND_HALF_UP`) y valores como `string`, nunca `number`.
- **Plataforma Android de `app-movil`.** Se agrega en la fase 3.
- **Advertencias de `npm audit`.** Quedan vulnerabilidades moderadas en dependencias transitivas, sin revisar.

## Comandos

```bash
npm ci                                   # instalar
npx nx run-many -t build lint test       # verificar todo
npx nx affected -t test                  # probar lo afectado
npx nx affected -t typecheck             # verificar tipos de lo afectado (también tools/*)
npx nx serve app-backend                 # backend en http://localhost:3000/api
npx nx serve app-admin                   # panel de administración en http://localhost:4200
npx nx serve app-pos                     # caja en el navegador
npx nx serve app-pos-desktop             # caja en Electron
npx nx run app-pos-mobile:cap-sync       # compilar y sincronizar Android
npx nx run app-pos-mobile:apk            # APK de depuración (backend por adb reverse tcp:3000)
npx nx run app-pos-mobile:cap-open       # abrir Android Studio
npx prisma validate --schema libs/backend/tenancy/prisma/tenant/schema.prisma
npx prisma validate --schema libs/backend/tenancy/prisma/control-plane/schema.prisma
```

Estos comandos también quedaron en la sección «Comandos» de `CLAUDE.md`.

## Ver la aplicación en el navegador

`app-admin` es la app con más interfaz hasta ahora: tiene el layout de TailAdmin, la marca, el tema claro/oscuro y los íconos.

1. Levantar el servidor de desarrollo:

   ```bash
   npx nx serve app-admin
   ```

   Compila y queda sirviendo en **http://localhost:4200**. Si el puerto está ocupado, se puede usar otro con `--port=4300`. Al guardar un archivo, la página se recarga sola.

2. Abrir http://localhost:4200 en el navegador.
3. Para detener el servidor: `Ctrl+C` en la terminal donde corre.

### Qué revisar

| Ruta o acción                                   | Qué se ve                                                                                                                                                                                             |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                             | Sin sesión, manda a `/ingresar`. Con sesión: layout de administración con el sidebar (logotipo MT y menú «Inicio»), el header (búsqueda, botón de tema y la persona) y la página «Inicio» provisional |
| Botón sol/luna del header                       | Alterna el modo claro y el oscuro. Sin una elección guardada, sigue la preferencia del sistema. La elección se guarda en el navegador (`localStorage`, clave `mt-theme`) y se mantiene al recargar    |
| Botón de tres líneas del header                 | Contrae y expande el sidebar. Contraído, muestra solo el ícono MT                                                                                                                                     |
| Ventana de menos de 1280 px                     | Vista móvil: el sidebar se abre como panel lateral y las acciones del header quedan bajo el botón «⋯»                                                                                                 |
| `/ingresar`                                     | Pantalla de ingreso con el panel de marca. Valida en español y autentica contra `app-backend` (ver «Ingresar con una cuenta» abajo). Con «Mantener la sesión iniciada», la sesión dura 30 días        |
| `/ingresar/comercio`                            | Elección de comercio, si la persona pertenece a varios                                                                                                                                                |
| `/activar#<token>`                              | Activación de la cuenta con el enlace de `invite-user`: elegir la contraseña                                                                                                                          |
| Cualquier ruta inexistente, p. ej. `/no-existe` | Página 404 con enlace «Volver al inicio»                                                                                                                                                              |
| Pestaña del navegador                           | Favicon MT y títulos en español, p. ej. «Inicio · MT Administración»                                                                                                                                  |

### Ingresar con una cuenta

`npx nx serve app-admin` manda `/api` a `http://localhost:3000` (`apps/app-admin/proxy.conf.json`), así que también hay que levantar `npx nx serve app-backend`. Para tener una cuenta:

1. El backend necesita `CONTROL_PLANE_DATABASE_URL`, las llaves de `TENANT_SECRETS_*` y `ACCESS_TOKEN_*`, y `ADMIN_BASE_URL` (ver `.env.example`), con la migración del plano de control aplicada.
2. Invitar a la persona (`libs/backend/tenancy/README.md`): `npx nx run app-backend:invite-user -- --tenant <slug> --email <correo> --name "<nombre>" --operator <correo de soporte> --owner`. Para probar otros permisos, `--role supervisor` o `--role cajero` (sin `--owner`).
3. Abrir el enlace que imprime (`http://localhost:4200/activar#…`), elegir la contraseña e ingresar en `/ingresar`.

Las demás apps Angular se levantan igual:

- `app-pos`, `app-public` y `app-movil`: con `npx nx serve <app>`. Muestran solo el shell con el botón de tema, porque todavía no tienen pantallas.
- `app-pos-desktop`: con `npx nx serve app-pos-desktop` se abre la caja en una ventana de Electron.

Las capturas de referencia del 27 de noviembre (inicio en claro, oscuro y móvil; ingreso con validaciones; 404 en oscuro) se tomaron con una ventana oculta de Electron y no se guardaron en el repositorio.
