import { InjectionToken, Provider } from '@angular/core';

/** Subopción del menú lateral. */
export interface TaNavSubItem {
  /** Texto visible, ya traducido con $localize por la app. */
  name: string;
  path: string;
  pro?: boolean;
  new?: boolean;
}

/** Opción del menú lateral. */
export interface TaNavItem {
  /** Texto visible, ya traducido con $localize por la app. */
  name: string;
  /**
   * SVG del ícono (24×24, `fill="currentColor"`). Se inserta como HTML de
   * confianza: debe ser una constante del código, nunca un dato del usuario
   * ni del servidor.
   */
  icon: string;
  path?: string;
  new?: boolean;
  subItems?: TaNavSubItem[];
  /**
   * Si devuelve `false`, la opción no se muestra (p. ej. sin permiso). Puede
   * leer signals. Ocultar no protege: la ruta y el servidor deciden.
   */
  visible?: () => boolean;
}

/** Menú del sidebar: sección principal y, opcionalmente, «Otros». */
export interface TaSidebarMenu {
  main: TaNavItem[];
  others?: TaNavItem[];
}

export const TA_SIDEBAR_MENU = new InjectionToken<TaSidebarMenu>(
  'TA_SIDEBAR_MENU',
  {
    factory: () => ({ main: [] }),
  },
);

/**
 * Registra el menú del sidebar de la app (en `app.config.ts`). Con una
 * función, se arma en un contexto de inyección (p. ej. para usar los permisos
 * de la sesión en `visible`).
 */
export function provideSidebarMenu(
  menu: TaSidebarMenu | (() => TaSidebarMenu),
): Provider {
  return typeof menu === 'function'
    ? { provide: TA_SIDEBAR_MENU, useFactory: menu }
    : { provide: TA_SIDEBAR_MENU, useValue: menu };
}
