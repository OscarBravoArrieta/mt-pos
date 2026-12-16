import { inject } from '@angular/core';
import { TaSidebarMenu } from '@mt-pos/shared-tailadmin';
import { PermissionsService } from './auth/permissions.service';

/** Ícono de inicio (24×24). Constante del código: el sidebar lo inserta como SVG de confianza. */
const HOME_ICON = `<svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" clip-rule="evenodd" d="M5.5 3.25C4.25736 3.25 3.25 4.25736 3.25 5.5V8.99998C3.25 10.2426 4.25736 11.25 5.5 11.25H9C10.2426 11.25 11.25 10.2426 11.25 8.99998V5.5C11.25 4.25736 10.2426 3.25 9 3.25H5.5ZM4.75 5.5C4.75 5.08579 5.08579 4.75 5.5 4.75H9C9.41421 4.75 9.75 5.08579 9.75 5.5V8.99998C9.75 9.41419 9.41421 9.74998 9 9.74998H5.5C5.08579 9.74998 4.75 9.41419 4.75 8.99998V5.5ZM5.5 12.75C4.25736 12.75 3.25 13.7574 3.25 15V18.5C3.25 19.7426 4.25736 20.75 5.5 20.75H9C10.2426 20.75 11.25 19.7427 11.25 18.5V15C11.25 13.7574 10.2426 12.75 9 12.75H5.5ZM4.75 15C4.75 14.5858 5.08579 14.25 5.5 14.25H9C9.41421 14.25 9.75 14.5858 9.75 15V18.5C9.75 18.9142 9.41421 19.25 9 19.25H5.5C5.08579 19.25 4.75 18.9142 4.75 18.5V15ZM12.75 5.5C12.75 4.25736 13.7574 3.25 15 3.25H18.5C19.7426 3.25 20.75 4.25736 20.75 5.5V8.99998C20.75 10.2426 19.7426 11.25 18.5 11.25H15C13.7574 11.25 12.75 10.2426 12.75 8.99998V5.5ZM15 4.75C14.5858 4.75 14.25 5.08579 14.25 5.5V8.99998C14.25 9.41419 14.5858 9.74998 15 9.74998H18.5C18.9142 9.74998 19.25 9.41419 19.25 8.99998V5.5C19.25 5.08579 18.9142 4.75 18.5 4.75H15ZM15 12.75C13.7574 12.75 12.75 13.7574 12.75 15V18.5C12.75 19.7426 13.7574 20.75 15 20.75H18.5C19.7426 20.75 20.75 19.7427 20.75 18.5V15C20.75 13.7574 19.7426 12.75 18.5 12.75H15ZM14.25 15C14.25 14.5858 14.5858 14.25 15 14.25H18.5C18.9142 14.25 19.25 14.5858 19.25 15V18.5C19.25 18.9142 18.9142 19.25 18.5 19.25H15C14.5858 19.25 14.25 18.9142 14.25 18.5V15Z" fill="currentColor"></path></svg>`;

/** Ícono de candado (24×24), mismo trazo que el de inicio. */
const PIN_ICON = `<svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" clip-rule="evenodd" d="M12 2.75C9.37665 2.75 7.25 4.87665 7.25 7.5V9.25H6.5C5.25736 9.25 4.25 10.2574 4.25 11.5V18.5C4.25 19.7426 5.25736 20.75 6.5 20.75H17.5C18.7426 20.75 19.75 19.7426 19.75 18.5V11.5C19.75 10.2574 18.7426 9.25 17.5 9.25H16.75V7.5C16.75 4.87665 14.6234 2.75 12 2.75ZM15.25 9.25V7.5C15.25 5.70507 13.7949 4.25 12 4.25C10.2051 4.25 8.75 5.70507 8.75 7.5V9.25H15.25ZM6.5 10.75C6.08579 10.75 5.75 11.0858 5.75 11.5V18.5C5.75 18.9142 6.08579 19.25 6.5 19.25H17.5C17.9142 19.25 18.25 18.9142 18.25 18.5V11.5C18.25 11.0858 17.9142 10.75 17.5 10.75H6.5ZM12 13.25C12.4142 13.25 12.75 13.5858 12.75 14V16C12.75 16.4142 12.4142 16.75 12 16.75C11.5858 16.75 11.25 16.4142 11.25 16V14C11.25 13.5858 11.5858 13.25 12 13.25Z" fill="currentColor"></path></svg>`;

/**
 * Menú lateral de app-admin (se arma en un contexto de inyección). Cada
 * módulo del MVP agrega aquí su entrada (catálogo, inventario, caja, fiscal,
 * reportes...) cuando se construya, con su permiso en `visible`, p. ej.
 * `visible: () => permissions.can('read', 'Report')`, y la misma regla en la
 * ruta con `requirePermission`.
 */
export function adminMenu(): TaSidebarMenu {
  const permissions = inject(PermissionsService);
  void permissions; // La usarán las opciones de los módulos.
  return {
    main: [
      {
        name: $localize`:Opción del menú lateral@@admin.menu.home:Inicio`,
        icon: HOME_ICON,
        path: '/',
      },
      {
        // Toda persona puede poner su propio PIN de caja.
        name: $localize`:Opción del menú lateral@@admin.menu.myPin:Mi PIN de caja`,
        icon: PIN_ICON,
        path: '/mi-pin',
      },
    ],
  };
}
