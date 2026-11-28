import { Component, EventEmitter, Input, Output } from '@angular/core';
import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { SignInFormData } from './schema';
import { ButtonComponent } from '../../../ui/button/button.component';
import { InputDirective } from '../../../ui/input/input.directive';

type SignInField = 'email' | 'password';

@Component({
  selector: 'ta-sign-in-form-fields',
  imports: [InputDirective, ButtonComponent, ReactiveFormsModule],
  templateUrl: './form.component.html',
  host: {
    class: 'contents',
  },
  styles: [
    `
      :host {
        display: contents;
      }
    `,
  ],
})
export class SignInFormFieldsComponent {
  @Input() className = '';
  /** Lo controla la app mientras valida las credenciales. */
  @Input() submitting = false;
  @Output() readonly formSubmit = new EventEmitter<SignInFormData>();

  showPassword = false;

  protected readonly text = {
    showPassword: $localize`:Botón para ver la contraseña@@ta.signIn.showPassword:Mostrar contraseña`,
    hidePassword: $localize`:Botón para ocultar la contraseña@@ta.signIn.hidePassword:Ocultar contraseña`,
    submit: $localize`:Botón de ingreso@@ta.signIn.submit:Ingresar`,
    submitting: $localize`:Botón de ingreso mientras se valida@@ta.signIn.submitting:Ingresando…`,
  };

  private readonly errors: Record<SignInField, Record<string, string>> = {
    email: {
      required: $localize`:Error de validación@@ta.signIn.emailRequired:Escriba su correo.`,
      email: $localize`:Error de validación@@ta.signIn.emailInvalid:Escriba un correo válido.`,
    },
    password: {
      required: $localize`:Error de validación@@ta.signIn.passwordRequired:Escriba su contraseña.`,
    },
  };

  signInForm = new FormGroup({
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    password: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required],
    }),
    keepLoggedIn: new FormControl(false, {
      nonNullable: true,
    }),
  });

  togglePasswordVisibility(): void {
    this.showPassword = !this.showPassword;
  }

  isFieldInvalid(fieldName: SignInField): boolean {
    const control = this.signInForm.controls[fieldName];
    return control.invalid && (control.dirty || control.touched);
  }

  getFieldError(fieldName: SignInField): string {
    const controlErrors = this.signInForm.controls[fieldName].errors;
    if (!controlErrors) {
      return '';
    }
    const key = Object.keys(this.errors[fieldName]).find(
      (k) => controlErrors[k],
    );
    return key ? this.errors[fieldName][key] : '';
  }

  onSubmit(): void {
    if (this.signInForm.invalid) {
      this.signInForm.markAllAsTouched();
      return;
    }
    this.formSubmit.emit(this.signInForm.getRawValue());
  }
}
