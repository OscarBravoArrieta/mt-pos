import { Component } from '@angular/core';
import {
  ComponentCardComponent,
  PageBreadcrumbComponent,
} from '@mt-pos/shared-tailadmin';

/** Inicio provisional: el tablero real llega con los módulos del MVP. */
@Component({
  selector: 'adm-home-page',
  imports: [PageBreadcrumbComponent, ComponentCardComponent],
  template: `
    <ta-page-breadcrumb [pageTitle]="title" />
    <ta-component-card [title]="title">
      <p
        class="text-sm text-gray-500 dark:text-gray-400"
        i18n="Texto de la página de inicio provisional@@admin.home.placeholder"
      >
        El panel de administración se irá llenando con los módulos del MVP:
        catálogo, inventario, caja, facturación y reportes.
      </p>
    </ta-component-card>
  `,
})
export class HomePage {
  protected readonly title = $localize`:Título de la página de inicio@@admin.home.title:Inicio`;
}
