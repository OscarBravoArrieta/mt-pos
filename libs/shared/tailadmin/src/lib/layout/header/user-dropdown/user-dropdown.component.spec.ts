import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { UserDropdownComponent } from './user-dropdown.component';
import { provideUserSession, TaUser } from './user-session';

describe('UserDropdownComponent', () => {
  function render(user: TaUser | null, signOut = vi.fn()) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideUserSession({
          user: signal(user),
          signInPath: '/ingresar',
          signOut,
        }),
      ],
    });
    const fixture = TestBed.createComponent(UserDropdownComponent);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement, signOut };
  }

  it('sin sesión muestra el enlace «Ingresar»', () => {
    const { root } = render(null);
    const link = root.querySelector('a');
    expect(link?.textContent?.trim()).toBe('Ingresar');
    expect(link?.getAttribute('href')).toBe('/ingresar');
  });

  it('con sesión muestra iniciales, nombre y permite cerrar sesión', () => {
    const { fixture, root, signOut } = render({
      name: 'Ana María Gómez',
      email: 'ana@tienda.co',
    });
    expect(root.textContent).toContain('AM');
    expect(root.textContent).toContain('Ana María Gómez');

    (root.querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(root.textContent).toContain('ana@tienda.co');

    const signOutButton = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Cerrar sesión'),
    );
    signOutButton?.click();
    expect(signOut).toHaveBeenCalledOnce();
  });
});
