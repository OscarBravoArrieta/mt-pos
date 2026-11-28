import { Component, Input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { GridShapeComponent } from '../../../common/grid-shape/grid-shape.component';
import { Error404Props } from './types';

/** Página 404 (adaptada de TailAdmin, sin las ilustraciones del template). */
@Component({
  selector: 'ta-error-404',
  imports: [RouterLink, GridShapeComponent],
  host: {
    class: 'block w-full',
  },
  template: `
    <div
      class="relative z-1 flex min-h-screen flex-col items-center justify-center overflow-hidden p-6 {{
        className
      }}"
    >
      <ta-grid-shape />

      <div class="mx-auto w-full max-w-60.5 text-center sm:max-w-118">
        <h1
          class="text-title-md xl:text-title-2xl mb-8 font-bold text-gray-800 dark:text-white/90"
        >
          {{ title }}
        </h1>

        <p
          class="text-[7rem] leading-none font-bold tracking-tight text-brand-700 sm:text-[9rem] dark:text-brand-400"
          aria-hidden="true"
        >
          404
        </p>

        <p
          class="mt-10 mb-6 text-base text-gray-700 sm:text-lg dark:text-gray-400"
        >
          {{ description }}
        </p>

        <a
          [routerLink]="homeHref"
          class="inline-flex h-12.5 items-center justify-center rounded-lg border border-gray-300 bg-white px-6 py-3.5 text-sm font-medium text-gray-700 shadow-theme-xs hover:bg-gray-50 hover:text-gray-800 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-white/3 dark:hover:text-gray-200"
        >
          {{ homeLinkText }}
        </a>
      </div>

      <p
        class="absolute start-1/2 bottom-6 -translate-x-1/2 text-center text-sm text-gray-500 dark:text-gray-400"
      >
        &copy; {{ currentYear }} Marjo Technology S.A.S.
      </p>
    </div>
  `,
})
export class Error404Component implements Error404Props {
  @Input() title =
    $localize`:Título de la página 404@@ta.error404.title:Página no encontrada`;
  @Input() description =
    $localize`:Texto de la página 404@@ta.error404.description:No encontramos la página que busca.`;
  @Input() homeLinkText =
    $localize`:Enlace de la página 404@@ta.error404.home:Volver al inicio`;
  @Input() homeHref = '/';
  @Input() className = '';

  readonly currentYear = new Date().getFullYear();
}
