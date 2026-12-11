import { Component, inject, OnInit, signal } from '@angular/core';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@mt-pos/shared-contracts';
import {
  AuthPageLayoutComponent,
  InputDirective,
} from '@mt-pos/shared-tailadmin';
import { authErrorMessage } from '../../auth/auth-messages';
import { AuthService } from '../../auth/auth.service';

function sameAsPassword(group: AbstractControl): ValidationErrors | null {
  const { password, confirmation } = group.value as {
    password: string;
    confirmation: string;
  };
  return confirmation && password !== confirmation ? { mismatch: true } : null;
}

/**
 * Activación de la cuenta con el enlace de `invite-user`
 * (`/activar#<token>`). El token va en el fragmento: el navegador no lo manda
 * al servidor ni en `Referer`. Al leerlo se quita de la barra de direcciones.
 */
@Component({
  selector: 'adm-activate-page',
  imports: [
    AuthPageLayoutComponent,
    InputDirective,
    ReactiveFormsModule,
    RouterLink,
  ],
  template: `
    <ta-auth-page-layout>
      <div class="flex w-full flex-1 flex-col lg:w-1/2">
        <div
          class="mx-auto flex w-full max-w-md flex-1 flex-col justify-center"
        >
          <div class="mb-5 sm:mb-8">
            <h1
              class="mb-2 text-title-sm font-semibold text-gray-800 sm:text-title-md dark:text-white/90"
              i18n="Título de la activación@@admin.activate.title"
            >
              Active su cuenta
            </h1>
            <p class="text-sm text-gray-500 dark:text-gray-400">
              {{ text.description }}
            </p>
          </div>

          @if (done()) {
            <div
              role="status"
              class="mb-5 rounded-[10px] border border-green-500/30 bg-green-50 px-4 py-3 text-sm text-green-700 dark:bg-green-500/15 dark:text-green-400"
              i18n="Activación exitosa@@admin.activate.done"
            >
              Listo. Su contraseña quedó guardada; ya puede ingresar.
            </div>
            <a
              routerLink="/ingresar"
              class="inline-flex h-11 w-full items-center justify-center rounded-[10px] bg-brand-500 px-5 text-sm font-medium text-brand-dark shadow-theme-xs hover:bg-brand-400"
              i18n="Enlace a ingresar@@admin.activate.goToSignIn"
              >Ingresar</a
            >
          } @else if (!token) {
            <div
              role="alert"
              class="rounded-[10px] border border-red-500/30 bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-500/15 dark:text-red-400"
            >
              {{ text.missingToken }}
            </div>
          } @else {
            @if (error()) {
              <div
                role="alert"
                class="mb-5 rounded-[10px] border border-red-500/30 bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-500/15 dark:text-red-400"
              >
                {{ error() }}
              </div>
            }
            <form
              [formGroup]="form"
              (ngSubmit)="submit()"
              class="space-y-5"
              noValidate
            >
              <div class="flex flex-col gap-2">
                <label
                  for="activate-password"
                  class="mb-1.5 text-sm font-medium text-gray-700 dark:text-gray-400"
                  i18n="Etiqueta del campo@@admin.activate.passwordLabel"
                  >Contraseña nueva</label
                >
                <input
                  ta-input
                  id="activate-password"
                  type="password"
                  autocomplete="new-password"
                  formControlName="password"
                  [error]="invalid('password')"
                  [attr.aria-invalid]="invalid('password') ? 'true' : null"
                />
                @if (invalid('password')) {
                  <div
                    role="alert"
                    class="text-sm text-red-500 dark:text-red-400"
                  >
                    {{ text.passwordRule }}
                  </div>
                }
              </div>
              <div class="flex flex-col gap-2">
                <label
                  for="activate-confirmation"
                  class="mb-1.5 text-sm font-medium text-gray-700 dark:text-gray-400"
                  i18n="Etiqueta del campo@@admin.activate.confirmationLabel"
                  >Repita la contraseña</label
                >
                <input
                  ta-input
                  id="activate-confirmation"
                  type="password"
                  autocomplete="new-password"
                  formControlName="confirmation"
                  [error]="mismatch()"
                  [attr.aria-invalid]="mismatch() ? 'true' : null"
                />
                @if (mismatch()) {
                  <div
                    role="alert"
                    class="text-sm text-red-500 dark:text-red-400"
                  >
                    {{ text.mismatch }}
                  </div>
                }
              </div>
              <button
                type="submit"
                [disabled]="submitting()"
                class="inline-flex h-11 w-full items-center justify-center rounded-[10px] bg-brand-500 px-5 text-sm font-medium text-brand-dark shadow-theme-xs hover:bg-brand-400 disabled:cursor-not-allowed disabled:bg-brand-200 dark:disabled:bg-brand-800"
              >
                {{ submitting() ? text.saving : text.save }}
              </button>
            </form>
          }
        </div>
      </div>
    </ta-auth-page-layout>
  `,
})
export class ActivatePage implements OnInit {
  private readonly auth = inject(AuthService);

  protected token = '';
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly done = signal(false);

  protected readonly text = {
    description: $localize`:Descripción de la activación@@admin.activate.description:Elija una contraseña de al menos ${PASSWORD_MIN_LENGTH}:min: caracteres. Puede ser una frase.`,
    passwordRule: $localize`:Error de validación@@admin.activate.passwordRule:Use entre ${PASSWORD_MIN_LENGTH}:min: y ${PASSWORD_MAX_LENGTH}:max: caracteres.`,
    mismatch: $localize`:Error de validación@@admin.activate.mismatch:Las contraseñas no coinciden.`,
    missingToken: $localize`:Enlace sin token@@admin.activate.missingToken:El enlace está incompleto. Ábralo completo desde el mensaje que recibió.`,
    save: $localize`:Botón de activación@@admin.activate.save:Guardar contraseña`,
    saving: $localize`:Botón de activación mientras guarda@@admin.activate.saving:Guardando…`,
  };

  protected readonly form = new FormGroup(
    {
      password: new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.minLength(PASSWORD_MIN_LENGTH),
          Validators.maxLength(PASSWORD_MAX_LENGTH),
        ],
      }),
      confirmation: new FormControl('', { nonNullable: true }),
    },
    { validators: sameAsPassword },
  );

  ngOnInit(): void {
    this.token = decodeURIComponent(location.hash.replace(/^#/, ''));
    if (this.token) {
      // Fuera de la barra de direcciones y del historial.
      history.replaceState(history.state, '', location.pathname);
    }
  }

  protected invalid(field: 'password'): boolean {
    const control = this.form.controls[field];
    return control.invalid && (control.dirty || control.touched);
  }

  protected mismatch(): boolean {
    const confirmation = this.form.controls.confirmation;
    return (
      this.form.hasError('mismatch') &&
      (confirmation.dirty || confirmation.touched)
    );
  }

  protected async submit(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.submitting.set(true);
    this.error.set(null);
    try {
      await this.auth.activate({
        token: this.token,
        password: this.form.controls.password.value,
      });
      this.done.set(true);
      this.form.reset();
    } catch (error) {
      this.error.set(authErrorMessage(error));
    } finally {
      this.submitting.set(false);
    }
  }
}
