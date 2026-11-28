import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import {
  Injectable,
  PLATFORM_ID,
  computed,
  inject,
  signal,
} from '@angular/core';

export type ThemeMode = 'light' | 'dark';

/** Clave en localStorage. El script en línea de cada index.html usa la misma. */
export const THEME_STORAGE_KEY = 'mt-theme';

/** Clases que activan el tema oscuro en <html>: la de los tokens y la de Ionic. */
const DARK_CLASSES = ['dark', 'ion-palette-dark'] as const;

/**
 * Tema claro / oscuro de la app.
 *
 * Arranca con la elección guardada o, si no hay, con la preferencia del
 * sistema. No usa red: funciona igual en la caja sin internet.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  private readonly modeState = signal<ThemeMode>(this.initialMode());
  readonly mode = this.modeState.asReadonly();
  readonly isDark = computed(() => this.modeState() === 'dark');

  constructor() {
    this.apply(this.modeState());
  }

  setMode(mode: ThemeMode): void {
    this.modeState.set(mode);
    this.apply(mode);
    this.persist(mode);
  }

  toggle(): void {
    this.setMode(this.isDark() ? 'light' : 'dark');
  }

  private initialMode(): ThemeMode {
    if (!this.isBrowser) {
      return 'light';
    }
    const stored = this.read();
    if (stored === 'light' || stored === 'dark') {
      return stored;
    }
    return this.document.defaultView?.matchMedia?.(
      '(prefers-color-scheme: dark)',
    ).matches
      ? 'dark'
      : 'light';
  }

  private apply(mode: ThemeMode): void {
    if (!this.isBrowser) {
      return;
    }
    const classes = this.document.documentElement.classList;
    for (const cls of DARK_CLASSES) {
      classes.toggle(cls, mode === 'dark');
    }
  }

  // localStorage puede no estar disponible (modo privado, almacenamiento bloqueado).
  private read(): string | null {
    try {
      return (
        this.document.defaultView?.localStorage.getItem(THEME_STORAGE_KEY) ??
        null
      );
    } catch {
      return null;
    }
  }

  private persist(mode: ThemeMode): void {
    if (!this.isBrowser) {
      return;
    }
    try {
      this.document.defaultView?.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // Sin almacenamiento el tema sigue funcionando; solo no se recuerda.
    }
  }
}
