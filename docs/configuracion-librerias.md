# Configuración de las librerías del monorrepo

Cómo se organizan, etiquetan y protegen las librerías de `libs/` en el monorrepo Nx de mt-pos, y cómo crear una nueva. El resumen de la decisión está en `docs/arquitectura.md` §1; este documento da el detalle.

## 1. Por qué importa

`shared/domain`, `shared/contracts`, `shared/tax` y `shared/fiscal-co` se ejecutan en dos lugares: en la caja (Angular sobre Electron o Capacitor, sin red) y en el backend (NestJS). El motor de impuestos y el CUDE deben dar **exactamente el mismo resultado** en ambos. Si una de estas librerías importa Angular, NestJS, Node o una API del navegador, deja de correr igual en los dos lados, o deja de correr del todo.

Antes de esta configuración nada lo impedía:

- Las reglas de lint solo restringían por `scope:*`; el tag `type:*` existía pero no se usaba.
- `scope:shared` mezclaba librerías Angular (`shared-ui`) con librerías que deben ser TypeScript puro. El backend podía importar `shared-ui`.
- `tsconfig.base.json` incluye `dom` para todos los proyectos: una librería pura podía usar `window` o `localStorage` sin error.

## 2. Estrategia: librerías no compilables con path aliases

- Las librerías **no tienen target `build`**. Cada app compila el código fuente de las librerías con su propio bundler: Angular/esbuild en las apps web, webpack en `app-backend`, esbuild en `app-pos-desktop`.
- Se resuelven por **path alias** en `tsconfig.base.json`, con el formato `@mt-pos/<carpeta>-<nombre>`:

  ```json
  "@mt-pos/shared-tax": ["./libs/shared/tax/src/index.ts"]
  ```

- **No se usan** librerías compilables o publicables ni el "TS solution setup" de Nx (workspaces + project references): Angular no admite project references y no hay consumidores fuera del repo.

## 3. Tags: tres dimensiones

Cada proyecto lleva un tag de cada dimensión. `@nx/enforce-module-boundaries` (en `eslint.config.mjs`) los hace cumplir al correr el lint.

| Dimensión       | Valores                                                 | Qué controla                           |
| --------------- | ------------------------------------------------------- | -------------------------------------- |
| `scope:`        | `shared`, `pos`, `backend`, `admin`, `public`, `movil`  | A qué app pertenece el código          |
| `type:`         | `app`, `feature`, `ui`, `data-access`, `domain`, `util` | La capa: quién puede depender de quién |
| `platform:`     | `agnostic`, `angular`, `node`                           | El runtime en el que corre             |
| `domain:fiscal` | (único valor)                                           | Marca el código fiscal de Colombia     |

### Asignación actual

| Proyecto                | Tags                                                                       |
| ----------------------- | -------------------------------------------------------------------------- |
| `libs/shared/domain`    | `scope:shared` `type:domain` `platform:agnostic`                           |
| `libs/shared/contracts` | `scope:shared` `type:domain` `platform:agnostic`                           |
| `libs/shared/tax`       | `scope:shared` `type:domain` `platform:agnostic`                           |
| `libs/shared/fiscal-co` | `scope:shared` `type:domain` `platform:agnostic` `domain:fiscal`           |
| `libs/shared/ui`        | `scope:shared` `type:ui` `platform:angular`                                |
| `libs/pos/local-db`     | `scope:pos` `type:data-access` `platform:agnostic`                         |
| `libs/pos/sync`         | `scope:pos` `type:data-access` `platform:agnostic`                         |
| `libs/backend/tenancy`  | `scope:backend` `type:data-access` `platform:node`                         |
| `apps/app-backend`      | `scope:backend` `type:app` `platform:node`                                 |
| `apps/app-pos-desktop`  | `scope:pos` `type:app` `platform:node`                                     |
| `apps/app-pos`          | `scope:pos` `type:app` `platform:angular`                                  |
| `apps/app-admin`        | `scope:admin` `type:app` `platform:angular`                                |
| `apps/app-public`       | `scope:public` `type:app` `platform:angular`                               |
| `apps/app-movil`        | `scope:movil` `type:app` `platform:angular`                                |
| `apps/app-pos-mobile`   | `scope:pos` `type:app` (sin `platform`: no tiene código TypeScript propio) |

Las apps también llevan `platform:*`. Sin ese tag, la regla no aplica a la app: por ejemplo, `app-backend` podría importar `shared-ui`.

Las librerías previstas que aún no existen (`pos/sync`, `pos/hardware`, `pos/feature-*`, `backend/authz`, `backend/feature-*`) reciben sus tags al crearse, según su capa y su runtime.

## 4. Reglas

### Por ámbito (`scope:*`)

- `scope:shared` solo depende de `scope:shared`.
- `scope:pos`, `scope:backend` y `scope:admin` dependen de lo suyo y de `scope:shared`.
- `scope:public` y `scope:movil` dependen de lo suyo y de `scope:shared`, pero **nunca** de `scope:pos` ni de `domain:fiscal`.

### Por capa (`type:*`)

Las dependencias solo van hacia abajo:

```
app ─► feature ─► ui ──────────┐
               └► data-access ─┴► domain ─► util
```

| Origen             | Puede depender de                                |
| ------------------ | ------------------------------------------------ |
| `type:app`         | cualquier capa                                   |
| `type:feature`     | `feature`, `ui`, `data-access`, `domain`, `util` |
| `type:ui`          | `ui`, `domain`, `util`                           |
| `type:data-access` | `data-access`, `domain`, `util`                  |
| `type:domain`      | `domain`, `util`                                 |
| `type:util`        | `util`                                           |

### Por runtime (`platform:*`)

- **`platform:agnostic`** solo depende de librerías `platform:agnostic` y tiene prohibidos estos paquetes:
  `@angular/*`, `@ionic/*`, `@capacitor/*`, `@capacitor-community/*`, `@nestjs/*`, `@prisma/*`, `rxjs`, `electron`, `better-sqlite3`.
- **Módulos de Node** (`node:*`, `fs`, `path`, `crypto`, `os`, `buffer`...): `bannedExternalImports` solo ve paquetes de npm y no los bloquea. Por eso cada librería agnóstica agrega `agnosticPlatformConfig` (exportado por `eslint.config.mjs` de la raíz), que los prohíbe con `no-restricted-imports`. Las pruebas (`*.spec.ts`) quedan fuera: pueden usar Node, por ejemplo `node:sqlite`.
- **`platform:angular`** no depende de `platform:node`.
- **`platform:node`** no depende de `platform:angular`.

Cuando el código agnóstico necesita algo de un runtime concreto (hash, SQLite, impresora, reloj), define un **puerto** (una interfaz) y lo implementa la app o una librería `angular`/`node`. Es el mismo patrón de `HardwarePort`.

### Ayudantes de prueba (`/testing`)

- Los puntos de entrada `/testing` de las librerías (`@mt-pos/pos-hardware/testing`, `@mt-pos/pos-local-db/testing`) solo se importan desde pruebas (`*.spec.ts`, `*.test.ts`), desde los `test-setup.ts` de Vitest, desde otros archivos de `src/testing` y desde `tools/`. Lo hace cumplir `@typescript-eslint/no-restricted-imports` en el `eslint.config.mjs` de la raíz, con el alias y con imports relativos (`../testing`), para que el decodificador ESC/POS o el SQLite de Node no terminen empaquetados en la caja o en el backend.
- Las carpetas `src/testing` sin alias (`libs/backend/tenancy`, `libs/backend/feature-sync`) quedan cubiertas igual: dentro de la librería, por el import relativo; desde otro proyecto, `@nx/enforce-module-boundaries` rechaza la ruta relativa. Hoy solo las usan las pruebas de concepto de `tools/offline-poc/`.
- `tools/` no es un proyecto de Nx y el CI no lo lintea; su exclusión cuenta solo al correr ESLint desde la raíz.
- Se usa la versión de typescript-eslint y no `no-restricted-imports`: en flat config, la última configuración de una regla reemplaza a las anteriores, y `agnosticPlatformConfig` ya usa la regla base.

## 5. TypeScript por runtime

En las librerías `platform:agnostic` (las cuatro de `shared/`, `pos/local-db` y `pos/sync`):

- `tsconfig.json` declara `"lib": ["es2022"]`, **sin `dom`**, y hereda `module: esnext` y `moduleResolution: bundler` de `tsconfig.base.json`.
- `tsconfig.lib.json` declara `"types": []`, **sin los tipos de Node**.

Con eso, usar `window`, `document`, `localStorage`, `Buffer` o `process` es un error de compilación, no solo de lint. Los `tsconfig.spec.json` sí incluyen los tipos de Node y Vitest, porque las pruebas corren en Node.

## 6. Dinero y determinismo en `shared/`

Reglas para el código de `shared/domain` y `shared/tax`:

- Una sola librería decimal para el dinero: `decimal.js` 10.6.0, con versión exacta. Cada librería usa su propia configuración con `Decimal.clone(...)` y no toca la global (ejemplo: `libs/shared/tax/src/lib/money.ts`). Nunca `number` para cálculos monetarios; los valores entran y salen como `string`.
- Nada de `Date.now()` ni `new Date()` dentro del motor: la hora entra como parámetro. Así el cálculo se puede reproducir en el backend.
- Las pruebas corren con Vitest en Node. Como el código es puro, el mismo resultado vale para la caja.

## 7. Cómo crear una librería nueva

### TypeScript puro (dominio, contratos, utilidades)

`nx.json` ya trae los valores por defecto de `@nx/js:library`: sin bundler, ESLint, Vitest en Node y `project.json`.

```bash
npx nx g @nx/js:library libs/shared/<nombre> \
  --name=shared-<nombre> \
  --importPath=@mt-pos/shared-<nombre> \
  --tags=scope:shared,type:domain,platform:agnostic
```

Si es `platform:agnostic`, después de generarla:

1. En `libs/.../tsconfig.json`: agregar `"lib": ["es2022"]` y quitar `"module": "commonjs"`.
2. En `libs/.../tsconfig.lib.json`: dejar `"types": []`.
3. En `libs/.../eslint.config.mjs`: `import baseConfig, { agnosticPlatformConfig } from '../../../eslint.config.mjs';` y `export default [...baseConfig, ...agnosticPlatformConfig];`.

### Angular (componentes, servicios de UI)

```bash
npx nx g @nx/angular:library libs/<carpeta>/<nombre> \
  --name=<carpeta>-<nombre> \
  --importPath=@mt-pos/<carpeta>-<nombre> \
  --tags=scope:<ámbito>,type:<capa>,platform:angular
```

### Lista de chequeo

- [ ] Nombre del proyecto `<carpeta>-<nombre>` y alias `@mt-pos/<carpeta>-<nombre>`.
- [ ] Un tag `scope:`, uno `type:` y uno `platform:`; `domain:fiscal` si aplica.
- [ ] Si es agnóstica: `tsconfig` sin `dom` ni tipos de Node, y `agnosticPlatformConfig` en su `eslint.config.mjs`.
- [ ] `npx nx lint <proyecto>` y `npx nx test <proyecto>` sin errores.

## 8. Verificación

Comandos:

```bash
npx nx run-many -t lint test
npx tsc -p libs/shared/tax/tsconfig.lib.json --noEmit   # repetir por cada lib agnóstica
npx nx graph                                             # revisar dependencias
```

Resultado de la verificación hecha al configurar (27 nov 2026):

- `nx run-many -t lint test`: 26 de 26 tareas correctas.
- `tsc --noEmit` correcto en `shared-domain`, `shared-contracts`, `shared-tax`, `shared-fiscal-co` y `pos-local-db`.
- Prueba negativa con archivos temporales (ya borrados). Las cinco violaciones fallaron como se esperaba:

| Import prohibido           | Dónde           | Lo detecta                                                  |
| -------------------------- | --------------- | ----------------------------------------------------------- |
| `@angular/core`            | `shared-tax`    | lint: `platform:agnostic` no puede importar `@angular/core` |
| `@mt-pos/shared-ui`        | `shared-tax`    | lint: `type:domain` solo depende de `domain` y `util`       |
| `@mt-pos/shared-ui`        | `app-backend`   | lint: `platform:node` no depende de `platform:angular`      |
| `@mt-pos/shared-fiscal-co` | `app-public`    | lint: `scope:public` no depende de `domain:fiscal`          |
| tipo `Window`              | `shared-domain` | `tsc`: `Cannot find name 'Window'`                          |

## 9. Archivos que se tocaron

| Archivo                                         | Cambio                                                  |
| ----------------------------------------------- | ------------------------------------------------------- |
| `eslint.config.mjs`                             | Reglas `type:*`, `platform:*` y `bannedExternalImports` |
| `nx.json`                                       | Valores por defecto de `@nx/js:library`                 |
| `tsconfig.base.json`                            | Aliases de las cuatro librerías nuevas                  |
| `apps/*/project.json`, `libs/*/*/project.json`  | Tag `platform:*`                                        |
| `libs/shared/{domain,contracts,tax,fiscal-co}/` | Librerías nuevas, vacías                                |
| `libs/pos/local-db/tsconfig*.json`              | Sin `dom` ni tipos de Node                              |
| `docs/arquitectura.md` §1                       | Resumen de la convención                                |

## 10. Pendientes

- ~~**Librería decimal.**~~ **Resuelto el 28 nov 2026:** `decimal.js` 10.6.0, instalada con el motor de impuestos (sección 6).
- **Hash del CUDE:** `fiscal-co` es agnóstica y no puede usar el módulo `crypto` de Node. Hay que elegir una librería que funcione igual en la caja y en el backend durante la prueba de concepto del CUDE.
- **Skill opcional:** si se crean librerías con frecuencia, conviene convertir la sección 7 en una skill, según `docs/claude-code.md`.
