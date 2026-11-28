import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ButtonComponent } from './button.component';

@Component({
  imports: [ButtonComponent],
  template: `<button ta-button variant="primary">Guardar</button>`,
})
class HostComponent {}

describe('ButtonComponent', () => {
  it('el botón primario usa el azul de marca con texto oscuro (blanco sobre brand-500 no cumple AA)', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector(
      'button',
    ) as HTMLButtonElement;
    expect(button.classList).toContain('bg-brand-500');
    expect(button.classList).toContain('text-brand-dark');
    expect(button.classList).not.toContain('text-white');
  });
});
