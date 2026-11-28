import { TestBed } from '@angular/core/testing';
import { SignInFormFieldsComponent } from './form.component';
import { SignInFormData } from './schema';

describe('SignInFormFieldsComponent', () => {
  function render() {
    const fixture = TestBed.createComponent(SignInFormFieldsComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const submit = () => {
      root.querySelector('form')?.dispatchEvent(new Event('submit'));
      fixture.detectChanges();
    };
    return { fixture, root, submit };
  }

  it('muestra los textos en español', () => {
    const { root } = render();
    expect(root.textContent).toContain('Correo');
    expect(root.textContent).toContain('Contraseña');
    expect(root.textContent).toContain('Mantener la sesión iniciada');
    expect(
      root.querySelector('button[type="submit"]')?.textContent?.trim(),
    ).toBe('Ingresar');
  });

  it('valida los campos obligatorios sin emitir', () => {
    const { fixture, root, submit } = render();
    const emitted: SignInFormData[] = [];
    fixture.componentInstance.formSubmit.subscribe((d) => emitted.push(d));
    submit();
    expect(emitted).toEqual([]);
    expect(root.textContent).toContain('Escriba su correo.');
    expect(root.textContent).toContain('Escriba su contraseña.');
  });

  it('rechaza un correo inválido', () => {
    const { fixture, root, submit } = render();
    fixture.componentInstance.signInForm.setValue({
      email: 'no-es-correo',
      password: 'x',
      keepLoggedIn: false,
    });
    submit();
    expect(root.textContent).toContain('Escriba un correo válido.');
  });

  it('emite las credenciales cuando el formulario es válido', () => {
    const { fixture, submit } = render();
    const emitted: SignInFormData[] = [];
    fixture.componentInstance.formSubmit.subscribe((d) => emitted.push(d));
    fixture.componentInstance.signInForm.setValue({
      email: 'ana@tienda.co',
      password: 'secreta',
      keepLoggedIn: true,
    });
    submit();
    expect(emitted).toEqual([
      { email: 'ana@tienda.co', password: 'secreta', keepLoggedIn: true },
    ]);
  });

  it('mientras la app valida, deshabilita el botón y cambia su texto', () => {
    const { fixture, root } = render();
    fixture.componentRef.setInput('submitting', true);
    fixture.detectChanges();
    const button = root.querySelector(
      'button[type="submit"]',
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent?.trim()).toBe('Ingresando…');
  });
});
