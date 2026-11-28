# shared-ui

UI compartida entre las apps Angular. Por ahora contiene la identidad visual de Marjo Technology S.A.S., extraída del Manual de Identidad Corporativa. El manual completo pesa 216 MB y no está en el repositorio.

## Logotipo

Archivos en `src/assets/brand/`. Cada app los publica en `/brand`.

| Forma              | Uso                                                            | Ancho mínimo en pantalla     |
| ------------------ | -------------------------------------------------------------- | ---------------------------- |
| `logo-principal-*` | Siglas MT con el nombre «Marjo Technology s.a.s.». Uso general | 130 px (35 mm en serigrafía) |
| `isotipo-*`        | Solo las siglas MT. Web, apps Android/iOS y tamaños pequeños   | 100 px                       |

Variaciones cromáticas (sufijo del archivo):

| Sufijo   | Cuándo                                                        |
| -------- | ------------------------------------------------------------- |
| `color`  | Sobre blanco. Versión principal                               |
| `blanco` | Sobre el azul corporativo, sobre negro o sobre gris `#3D3D3D` |
| `negro`  | Sobre blanco, cuando no se puede usar color                   |
| `gris`   | Gris `#3D3D3D` sobre blanco                                   |

También hay PNG a color de 1024 px de ancho (`*-color-1024.png`) para correos y documentos.

En Angular:

```html
<ui-brand-logo />
<!-- principal, color -->
<ui-brand-logo form="isotipo" tone="blanco" />
```

### Reglas del manual

- **Área de protección:** alrededor del logotipo hay que dejar un margen libre de 4X, donde X es el módulo de la retícula de 12X × 13X sobre la que se construye la marca.
- **No** cambiar el tono de los colores, deformar las proporciones (vertical u horizontal), cambiar los colores ni mover sus elementos.

## Colores y tipografía

Están en `src/styles/brand.css` como tokens de Tailwind 4. Se importan en el `styles.css` de la app después de `@import "tailwindcss";`.

| Token                   | Valor                               | Clases de Tailwind                          |
| ----------------------- | ----------------------------------- | ------------------------------------------- |
| `--color-brand-primary` | `#42A3B1`                           | `bg-brand-primary`, `border-brand-primary`… |
| `--color-brand-dark`    | `#211915`                           | `text-brand-dark`…                          |
| `--color-brand-gray`    | `#3D3D3D`                           | `bg-brand-gray`…                            |
| `--color-brand-white`   | `#FFFFFF`                           | `text-brand-white`…                         |
| `--font-brand-display`  | Neuropolitical                      | `font-brand-display`                        |
| `--font-brand-sans`     | Acumin Variable Concept, Myriad Pro | `font-brand-sans`                           |

**Contraste:** el azul corporativo sobre blanco da 2.96:1 y no cumple WCAG AA para texto. No lo uses como color de texto sobre blanco ni pongas texto blanco sobre botones azules. Sobre fondos azules, usa `text-brand-dark` (5.85:1).

**Fuentes:** Acumin, Neuropolitical y Myriad Pro tienen licencia comercial y no se incluyen. Mientras no se licencien para web, se muestran las fuentes del sistema.

## Tema claro / oscuro

- `src/styles/theme.css` define las variables `--mt-*` para los dos temas, en CSS plano. Sirve también en Ionic, que no usa Tailwind.
- `brand.css` las expone como clases de Tailwind (`bg-surface`, `text-on-surface`, `text-on-surface-muted`, `bg-accent`, `text-on-accent`, `border-border`) y agrega la variante `dark:` por clase.
- `ThemeService` guarda el tema en un signal. Lo recuerda en `localStorage` (clave `mt-theme`) y, si no hay nada guardado, usa la preferencia del sistema. Pone las clases `dark` e `ion-palette-dark` en `<html>`. No usa red y es seguro con SSR.
- `<ui-theme-toggle />` es el botón accesible de alternancia (`aria-pressed`). Su etiqueta va por `$localize` con el ID `ui.theme.toggle`.
- Cada `index.html` lleva un script en línea que aplica el tema guardado antes de que arranque Angular, para que no haya parpadeo.

| Variable                         | Claro                 | Oscuro                  |
| -------------------------------- | --------------------- | ----------------------- |
| `--mt-surface`                   | `#FFFFFF`             | `#211915`               |
| `--mt-surface-raised`            | `#FFFFFF`             | `#3D3D3D`               |
| `--mt-on-surface`                | `#211915`             | `#FFFFFF`               |
| `--mt-on-surface-muted`          | `#3D3D3D`             | blanco al 72 % (9.40:1) |
| `--mt-accent` / `--mt-on-accent` | `#42A3B1` / `#211915` | igual                   |

## Íconos

`src/assets/brand/icons/` contiene:

- `favicon.ico` (16, 32 y 48 px);
- `favicon.svg`;
- `apple-touch-icon.png` (180 px);
- `icon-192.png`, `icon-512.png` e `icon-maskable-512.png`.

Todos muestran el MT blanco sobre azul. Las apps los publican en la raíz. Se generan con `node tools/brand/generate-icons.mjs`, que también produce el ícono del lanzador de Android de `app-pos-mobile`.

Para aplicar todo esto a una app nueva, usa la skill `.claude/skills/aplicar-diseno-marca`.

**Diferencia de color:** los vectores del logotipo traen `#41A2B0` y `#040006`. Los archivos usan los valores web que declara el manual (`#42A3B1` y `#211915`). La diferencia no se nota a la vista.
