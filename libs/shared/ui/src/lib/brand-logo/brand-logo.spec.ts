import { TestBed } from '@angular/core/testing';
import { BrandLogo } from './brand-logo';

describe('BrandLogo', () => {
  function render(inputs: Record<string, unknown> = {}): HTMLImageElement {
    const fixture = TestBed.createComponent(BrandLogo);
    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector(
      'img',
    ) as HTMLImageElement;
  }

  it('usa por defecto el logotipo principal a color', () => {
    const img = render();
    expect(img.getAttribute('src')).toBe('brand/logo-principal-color.svg');
    expect(img.getAttribute('alt')).toBe('Marjo Technology S.A.S.');
    expect(img.style.minWidth).toBe('130px');
  });

  it('elige el isotipo y la variación cromática', () => {
    const img = render({ form: 'isotipo', tone: 'blanco' });
    expect(img.getAttribute('src')).toBe('brand/isotipo-blanco.svg');
    expect(img.style.minWidth).toBe('100px');
  });
});
