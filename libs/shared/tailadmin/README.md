# shared-tailadmin

Base de [TailAdmin Free Angular](https://github.com/TailAdmin/free-angular-tailwind-dashboard) (licencia MIT, ver `LICENSE-TAILADMIN.md`) adaptada a la marca Marjo Technology. La usan:

- `app-admin`: layout completo (sidebar, header), pantalla de ingreso y página 404;
- `app-public`: solo los estilos y los componentes UI.

Se tomó la versión 1.3.1 del template (commit `849c77c`, 17 de noviembre de 2026). **No incluye las páginas demo** (dashboard e-commerce, gráficos, calendario, tablas, perfil, facturas), ni sus dependencias (apexcharts, fullcalendar, swiper, jsvectormap, flatpickr). Si un módulo las necesita, se traen entonces, desde el template, con la misma adaptación.

## Contenido

| Parte             | Qué hay                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout            | `TaLayoutComponent` (sidebar, header, backdrop), `AuthPageLayoutComponent`, `SidebarService`, `DropdownService`                                             |
| Menú lateral      | `provideSidebarMenu({ main, others? })`: cada app define su menú, con nombres traducidos con `$localize` e íconos SVG constantes                            |
| Sesión del header | `provideUserSession({ user, signInPath, signOut })`: sin sesión muestra «Ingresar»; con sesión, iniciales, nombre, correo y «Cerrar sesión»                 |
| Páginas           | `SignInContentComponent` (emite `signIn` con las credenciales y recibe `submitting`), `Error404Component`                                                   |
| UI                | alert, avatar, badge, button, button-group, dropdown, input, radio, select, separator, switch, table, textarea, component-card, page-breadcrumb, grid-shape |
| Estilos           | `src/styles/tailadmin.css`: tema, capa base y utilidades del menú del template                                                                              |

Selectores con prefijo `ta-`, por ejemplo `<ta-layout>` o `<button ta-button>`.

## Uso en una app

En `styles.css`, en este orden:

```css
@import 'tailwindcss';
@import '../../../libs/shared/ui/src/styles/brand.css';
@import '../../../libs/shared/ui/src/styles/theme.css';
@import '../../../libs/shared/tailadmin/src/styles/tailadmin.css';
```

En `project.json`, publicar las imágenes de la librería (la cuadrícula decorativa):

```json
{ "glob": "**/*", "input": "libs/shared/tailadmin/src/assets", "output": "." }
```

En `app.config.ts`, registrar el menú con `provideSidebarMenu(...)` y, cuando exista autenticación, la sesión con `provideUserSession(...)`. Para las rutas, ver `apps/app-admin/src/app/app.routes.ts`.

## Cambios frente al template

- **Marca.** La escala `brand-25…950` se derivó del azul `#42A3B1` en OKLCH (`tools/brand/brand-scale.mjs`) y sustituye al azul `#465FFF`. Los logotipos son los de `@mt-pos/shared-ui`.
  - Con el sidebar contraído, en el header móvil y en el panel de ingreso se usa el ícono de la app, porque el isotipo exige un mínimo de 100 px.
- **Contraste (WCAG AA).**
  - El texto de marca sobre fondos claros va en `brand-700` (5.67:1); en `brand-500` daría 2.96:1.
  - Los botones y badges primarios llevan texto oscuro `brand-dark` sobre `brand-500` (5.85:1), y al pasar el mouse cambian a `brand-400` (7.74:1).
- **Fuente.** Outfit autoalojada (`@fontsource-variable/outfit`) en lugar de Google Fonts.
- **Tema.** El tema claro/oscuro lo maneja `ThemeService` de `@mt-pos/shared-ui` (clase `.dark`). Se quitaron el `ThemeService` y los botones de tema del template.
  - En estas apps, las variables `--mt-*` usan los grises de TailAdmin, para que el fondo y el sidebar combinen. El azul de marca queda como acento.
- **Español e i18n.** Todos los textos visibles están en es-CO con IDs `ta.*` para `@angular/localize`.
  - Se quitaron el selector de idioma y RTL, las notificaciones de ejemplo, el widget promocional y el ingreso con Google/X.
  - También se quitaron los enlaces a registro y a recuperación de contraseña, porque esas pantallas no existen.
- **Código.** Pasa el lint del repo:
  - `inject()` en lugar de parámetros del constructor;
  - las salidas `close` y `click` renombradas, por ser nombres de eventos nativos;
  - el backdrop se cierra con Escape.
- **Dependencias.** `@angular/cdk` 22.2.7, `@spartan-ng/brain` 1.6.3 (la que usa el template), `clsx` 2.1.1 y `tw-animate-css` 1.4.0.
  - spartan 1.11 salió el 27 de noviembre de 2026 y cambia su API: la actualización se hará aparte.

## Presupuesto de `app-admin`

El bundle inicial de `app-admin` pesa unos 577 kB (134 kB comprimido) por Angular, CDK, formularios y el layout. El aviso de presupuesto de esa app se subió a 750 kB. El error sigue en 1 MB.
