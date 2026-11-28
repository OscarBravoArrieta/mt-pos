---
name: aplicar-diseno-marca
description: Aplica la identidad visual de Marjo Technology a una app Angular del monorrepo. Cubre tokens de color y tipografía, el tema claro/oscuro con el botón ui-theme-toggle, favicons e íconos PWA, el manifest e i18n con @angular/localize. Úsala al crear una app Angular nueva, o cuando pidan aplicar la marca, el diseño, los colores, el modo oscuro/claro o los íconos/favicons a una app, o regenerar los íconos de marca.
---

# Aplicar el diseño de marca a una app Angular

Todo lo reutilizable vive en `libs/shared/ui` (`@mt-pos/shared-ui`). Esta skill solo conecta una app con esa librería; no copies estilos ni lógica de tema dentro de la app.

Antes de empezar, lee:

- `libs/shared/ui/README.md`: reglas del logotipo, tokens y contraste.
- `libs/shared/ui/src/styles/brand.css` y `theme.css`: los tokens reales.
- Una app ya configurada como referencia: `apps/app-admin` (Tailwind) o `apps/app-movil` (Ionic sin Tailwind).

## 1. Estilos

**App con Tailwind** (`app-pos`, `app-admin`, `app-public` y cualquier app nueva sin Ionic):

1. Copia `apps/app-admin/.postcssrc.json` a la raíz de la app.
2. En `src/styles.css`, en este orden:
   ```css
   @import "tailwindcss";
   @import "../../../libs/shared/ui/src/styles/brand.css";
   @import "../../../libs/shared/ui/src/styles/theme.css";
   ```
   La ruta relativa depende de la profundidad de la app.

**App con TailAdmin** (`app-admin`, `app-public` y cualquier panel nuevo): agrega `@import "../../../libs/shared/tailadmin/src/styles/tailadmin.css";` después de `theme.css`, y publica `libs/shared/tailadmin/src/assets`.

- Si la app usa el layout de administración, sigue `libs/shared/tailadmin/README.md`: `provideSidebarMenu`, `provideUserSession`, `TaLayoutComponent` en las rutas, ingreso y 404. Referencia: `apps/app-admin`.
- Para colores de marca con TailAdmin usa la escala `brand-25…950`: texto `brand-700` en modo claro y `brand-400` en oscuro; botones `bg-brand-500` con `text-brand-dark`.

**App con Ionic** (sin Tailwind: `brand.css` usa directivas de Tailwind y no compila sin él). En `src/styles.scss`, después de los CSS base de Ionic:

```scss
@use '@ionic/angular/css/palettes/dark.class.css';
@use '../../../libs/shared/ui/src/styles/theme.css';
```

Luego mapea `--ion-color-primary*` al azul `#42a3b1`, con contraste `#211915`. Copia el bloque de `apps/app-movil/src/styles.scss`.

## 2. Assets e íconos (`project.json`, target `build.options.assets`)

```json
{ "glob": "*.{svg,png}", "input": "libs/shared/ui/src/assets/brand", "output": "brand" },
{ "glob": "*", "input": "libs/shared/ui/src/assets/brand/icons", "output": "." }
```

Después:

- Borra `public/favicon.ico` de la app: lo reemplaza el de la marca.
- Crea `public/manifest.webmanifest`. Copia el de `apps/app-admin/public/` y cambia `name` y `short_name`.

## 3. `src/index.html`

- `<html lang="es-CO">` y un `<title>` con el nombre de la app.
- En `<head>`, copia el bloque de `apps/app-admin/src/index.html`. Incluye:
  - `theme-color`;
  - los enlaces a `favicon.ico`, `favicon.svg`, `apple-touch-icon.png` y `manifest.webmanifest`;
  - el **script en línea anti-parpadeo**, que aplica el tema guardado antes de que arranque Angular.

El script usa la clave `mt-theme` y las clases `dark` e `ion-palette-dark`, las mismas que `ThemeService`. Si cambias una, cambia las dos.

## 4. i18n con `@angular/localize`

CLAUDE.md exige que todo texto visible vaya por i18n. En la app:

- `project.json`:
  - `"i18n": { "sourceLocale": "es-CO" }` en la raíz;
  - `"@angular/localize/init"` en `build.options.polyfills`;
  - el target `extract-i18n` (executor `@angular/build:extract-i18n`, `buildTarget: "<app>:build"`).
- `tsconfig.app.json` y `tsconfig.spec.json`: agrega `"@angular/localize"` a `compilerOptions.types`.
- `src/test-setup.ts`: `import '@angular/localize/init';` como primera línea.
- Textos con ID estable: `` $localize`:descripción@@ambito.clave:Texto en español` ``.

## 5. Botón de modo oscuro / claro

En el componente raíz (`src/app/app.ts`), importa `ThemeToggle` de `@mt-pos/shared-ui`, agrégalo a `imports` y ponlo en `app.html`:

```html
<ui-theme-toggle class="app-theme-toggle" />
```

Mientras no haya un layout real, ubícalo fijo en una esquina (ver `apps/app-admin/src/app/app.css`). En Ionic, va dentro de `<ion-app>` y respeta `env(safe-area-inset-top)`.

Agrega a `app.spec.ts` una prueba que verifique que existe `ui-theme-toggle button`.

Con el layout de TailAdmin no hace falta ponerlo en el shell: el header de `TaLayoutComponent` ya incluye `<ui-theme-toggle>`, y la pantalla de ingreso lo muestra abajo a la derecha. En ese caso, la prueba navega a una ruta con el layout (ver `apps/app-admin/src/app/app.spec.ts`).

## 6. Reglas de color al maquetar

- Usa tokens semánticos que cambian con el tema: `bg-surface`, `bg-surface-raised`, `text-on-surface`, `text-on-surface-muted`, `bg-accent`, `text-on-accent` y `border-border`.
  - Usa los tokens de marca fijos (`brand-*`) solo cuando el color no deba cambiar con el tema.
  - En CSS plano, usa las variables `--mt-*`.
- **El azul `#42A3B1` sobre blanco no sirve para texto** (2.96:1, no cumple AA). En modo claro, úsalo en fondos, bordes e íconos. Sobre azul, el texto va en `#211915` (`text-on-accent`), nunca en blanco.
- En modo oscuro, el azul sí sirve como texto sobre `#211915` (5.85:1).
- No inventes colores: los únicos son los del manual (ver el README). Si hace falta uno nuevo, propónlo y pide confirmación.
- Logotipo: `<ui-brand-logo form="principal|isotipo" tone="color|blanco|negro|gris" />`. Respeta los anchos mínimos y el área de protección del README.

## 7. Regenerar los íconos

Si cambia el isotipo (`libs/shared/ui/src/assets/brand/isotipo-blanco.svg`) o el azul:

```bash
node tools/brand/generate-icons.mjs
```

Regenera los favicons, los íconos PWA/Apple y el lanzador de Android de `app-pos-mobile`. Revisa visualmente los PNG antes de hacer commit, y después corre `npx nx run app-pos-mobile:cap-sync`.

## 8. Verificación

1. Corre `npx nx run-many -t build lint test -p <app> shared-ui` y comprueba que pasa.
2. En `dist/apps/<app>/browser` deben existir `favicon.ico`, `favicon.svg`, `apple-touch-icon.png`, `icon-*.png`, `manifest.webmanifest` y `brand/`.
3. `npx nx extract-i18n <app> --output-path=tmp/i18n` debe incluir `ui.theme.toggle`. Borra `tmp/i18n` al terminar.
4. Con la app en marcha (`npx nx serve <app>`), comprueba tres cosas:
   - el botón cambia la clase `dark` de `<html>` y el fondo (`#FFFFFF` ↔ `#211915`);
   - el tema se mantiene al recargar;
   - el favicon MT se ve en la pestaña.
