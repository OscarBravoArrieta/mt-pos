import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ThemeService } from '../theme/theme.service';

/**
 * Botón para alternar entre modo claro y modo oscuro.
 *
 * Es un botón de alternancia accesible: la etiqueta no cambia y el estado se
 * anuncia con `aria-pressed` (presionado = modo oscuro activo).
 * Usa las variables de theme.css, así que funciona con o sin Tailwind.
 */
@Component({
  selector: 'ui-theme-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      [attr.aria-pressed]="theme.isDark()"
      [attr.aria-label]="label"
      [title]="label"
      (click)="theme.toggle()"
    >
      @if (theme.isDark()) {
        <!-- Sol: en modo oscuro, ofrece volver a la luz. -->
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="4.5" />
          <path
            d="M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77"
          />
        </svg>
      } @else {
        <!-- Luna. -->
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1Z" />
        </svg>
      }
    </button>
  `,
  styles: `
    :host {
      display: inline-block;
    }
    button {
      display: inline-grid;
      place-items: center;
      width: 2.5rem;
      height: 2.5rem;
      padding: 0;
      border: 1px solid var(--mt-border, #42a3b1);
      border-radius: 9999px;
      background: var(--mt-surface-raised, #ffffff);
      color: var(--mt-on-surface, #211915);
      cursor: pointer;
    }
    button:hover {
      border-color: var(--mt-accent, #42a3b1);
    }
    button:focus-visible {
      outline: 2px solid var(--mt-accent, #42a3b1);
      outline-offset: 2px;
    }
    svg {
      width: 1.25rem;
      height: 1.25rem;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
  `,
})
export class ThemeToggle {
  protected readonly theme = inject(ThemeService);
  protected readonly label = $localize`:Botón que alterna el tema de la aplicación@@ui.theme.toggle:Modo oscuro`;
}
