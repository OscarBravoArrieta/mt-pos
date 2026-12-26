import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TaSidebarComponent } from './ta-sidebar.component';
import { provideSidebarMenu, TaSidebarMenu } from './sidebar-menu';

const ICON =
  '<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="currentColor"></path></svg>';

describe('TaSidebarComponent', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false }) as MediaQueryList),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  function render(menu: TaSidebarMenu): HTMLElement {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideSidebarMenu(menu)],
    });
    const fixture = TestBed.createComponent(TaSidebarComponent);
    fixture.componentInstance.sidebarService.setExpanded(true);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const texts = (root: HTMLElement, selector: string) =>
    [...root.querySelectorAll(selector)].map((e) => e.textContent?.trim());

  it('muestra el menú que provee la app, en español', () => {
    const root = render({ main: [{ name: 'Inicio', icon: ICON, path: '/' }] });
    expect(texts(root, '.menu-item-text')).toEqual(['Inicio']);
    expect(root.textContent).toContain('Menú');
  });

  it('oculta las opciones con visible() en false y reacciona a signals', async () => {
    const allowed = signal(false);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideSidebarMenu(() => ({
          main: [
            { name: 'Inicio', icon: ICON, path: '/' },
            {
              name: 'Reportes',
              icon: ICON,
              path: '/reportes',
              visible: allowed,
            },
          ],
        })),
      ],
    });
    const fixture = TestBed.createComponent(TaSidebarComponent);
    fixture.componentInstance.sidebarService.setExpanded(true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(texts(root, '.menu-item-text')).toEqual(['Inicio']);
    allowed.set(true);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(texts(root, '.menu-item-text')).toEqual(['Inicio', 'Reportes']);
  });

  it('oculta la sección «Otros» si la app no la define', () => {
    const root = render({ main: [{ name: 'Inicio', icon: ICON, path: '/' }] });
    expect(root.textContent).not.toContain('Otros');
  });

  it('muestra la sección «Otros» cuando tiene opciones', () => {
    const root = render({
      main: [{ name: 'Inicio', icon: ICON, path: '/' }],
      others: [{ name: 'Ayuda', icon: ICON, path: '/ayuda' }],
    });
    expect(root.textContent).toContain('Otros');
    expect(texts(root, '.menu-item-text')).toEqual(['Inicio', 'Ayuda']);
  });

  it('usa el logotipo de la marca, sin el widget promocional del template', () => {
    const root = render({ main: [] });
    expect(root.querySelector('ui-brand-logo')).not.toBeNull();
    expect(root.textContent).not.toContain('Purchase');
  });
});
