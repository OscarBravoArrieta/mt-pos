import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { THEME_STORAGE_KEY, ThemeService } from './theme.service';

describe('ThemeService', () => {
  const html = document.documentElement;

  function mockSystemPreference(dark: boolean): void {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: dark }) as MediaQueryList),
    );
  }

  beforeEach(() => {
    localStorage.clear();
    html.classList.remove('dark', 'ion-palette-dark');
    mockSystemPreference(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('arranca con la preferencia del sistema si no hay tema guardado', () => {
    mockSystemPreference(true);
    const theme = TestBed.inject(ThemeService);
    expect(theme.mode()).toBe('dark');
    expect(html.classList.contains('dark')).toBe(true);
    expect(html.classList.contains('ion-palette-dark')).toBe(true);
  });

  it('el tema guardado tiene prioridad sobre el sistema', () => {
    mockSystemPreference(true);
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    const theme = TestBed.inject(ThemeService);
    expect(theme.mode()).toBe('light');
    expect(html.classList.contains('dark')).toBe(false);
  });

  it('alterna, aplica las clases y recuerda la elección', () => {
    const theme = TestBed.inject(ThemeService);
    expect(theme.isDark()).toBe(false);

    theme.toggle();
    expect(theme.isDark()).toBe(true);
    expect(html.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    theme.toggle();
    expect(theme.isDark()).toBe(false);
    expect(html.classList.contains('ion-palette-dark')).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('sigue funcionando si localStorage falla', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    const theme = TestBed.inject(ThemeService);
    expect(() => theme.toggle()).not.toThrow();
    expect(theme.isDark()).toBe(true);
  });

  it('en el servidor (SSR) no toca el documento', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM_ID, useValue: 'server' }],
    });
    const theme = TestBed.inject(ThemeService);
    theme.setMode('dark');
    expect(theme.mode()).toBe('dark');
    expect(html.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });
});
