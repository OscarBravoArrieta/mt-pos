import { TestBed } from '@angular/core/testing';
import { ThemeService } from '../theme/theme.service';
import { ThemeToggle } from './theme-toggle';

describe('ThemeToggle', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove('dark', 'ion-palette-dark');
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false }) as MediaQueryList),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function render() {
    const fixture = TestBed.createComponent(ThemeToggle);
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector(
      'button',
    ) as HTMLButtonElement;
    return { fixture, button };
  }

  it('es un botón de alternancia con etiqueta accesible', () => {
    const { button } = render();
    expect(button.getAttribute('aria-label')).toBe('Modo oscuro');
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('al hacer clic activa el modo oscuro y lo anuncia', () => {
    const { fixture, button } = render();
    button.click();
    fixture.detectChanges();
    expect(TestBed.inject(ThemeService).isDark()).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });
});
