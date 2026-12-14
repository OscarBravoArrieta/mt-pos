import { Component, inject, signal } from '@angular/core';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import { PIN_LENGTH, pinProblem } from '@mt-pos/shared-authz';
import { InputDirective } from '@mt-pos/shared-tailadmin';
import { PinFailure, PinService } from '../../auth/pin.service';

function pinRule(control: AbstractControl): ValidationErrors | null {
  const problem = pinProblem(control.value);
  if (problem === 'FORMAT') return { format: true };
  if (problem === 'TRIVIAL') return { trivial: true };
  return null;
}

function samePin(group: AbstractControl): ValidationErrors | null {
  const { pin, confirmation } = group.value as {
    pin: string;
    confirmation: string;
  };
  return confirmation && pin !== confirmation ? { mismatch: true } : null;
}

/**
 * «Mi PIN»: la persona pone el PIN con el que entra a la caja
 * (docs/arquitectura.md §5). Pide la contraseña actual; el PIN llega a las
 * cajas en su próximo syncPull.
 */
@Component({
  selector: 'adm-my-pin-page',
  imports: [InputDirective, ReactiveFormsModule],
  template: `
    <div class="mx-auto w-full max-w-md">
      <div class="mb-5 sm:mb-8">
        <h1
          class="mb-2 text-title-sm font-semibold text-gray-800 dark:text-white/90"
          i18n="Título de la página del PIN@@admin.myPin.title"
        >
          Mi PIN de caja
        </h1>
        <p class="text-sm text-gray-500 dark:text-gray-400">
          {{ text.description }}
        </p>
      </div>

      @if (done()) {
        <div
          role="status"
          class="mb-5 rounded-[10px] border border-green-500/30 bg-green-50 px-4 py-3 text-sm text-green-700 dark:bg-green-500/15 dark:text-green-400"
          i18n="PIN guardado@@admin.myPin.done"
        >
          Listo. Su PIN llega a las cajas la próxima vez que se sincronicen.
        </div>
      }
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
            for="my-pin"
            class="mb-1.5 text-sm font-medium text-gray-700 dark:text-gray-400"
            i18n="Etiqueta del campo@@admin.myPin.pinLabel"
            >PIN nuevo</label
          >
          <input
            ta-input
            id="my-pin"
            type="password"
            inputmode="numeric"
            autocomplete="off"
            [attr.maxlength]="pinLength"
            formControlName="pin"
            [error]="invalid('pin')"
            [attr.aria-invalid]="invalid('pin') ? 'true' : null"
          />
          @if (invalid('pin')) {
            <div role="alert" class="text-sm text-red-500 dark:text-red-400">
              {{
                form.controls.pin.hasError('trivial')
                  ? text.trivial
                  : text.format
              }}
            </div>
          }
        </div>
        <div class="flex flex-col gap-2">
          <label
            for="my-pin-confirmation"
            class="mb-1.5 text-sm font-medium text-gray-700 dark:text-gray-400"
            i18n="Etiqueta del campo@@admin.myPin.confirmationLabel"
            >Repita el PIN</label
          >
          <input
            ta-input
            id="my-pin-confirmation"
            type="password"
            inputmode="numeric"
            autocomplete="off"
            [attr.maxlength]="pinLength"
            formControlName="confirmation"
            [error]="mismatch()"
            [attr.aria-invalid]="mismatch() ? 'true' : null"
          />
          @if (mismatch()) {
            <div role="alert" class="text-sm text-red-500 dark:text-red-400">
              {{ text.mismatch }}
            </div>
          }
        </div>
        <div class="flex flex-col gap-2">
          <label
            for="my-pin-password"
            class="mb-1.5 text-sm font-medium text-gray-700 dark:text-gray-400"
            i18n="Etiqueta del campo@@admin.myPin.passwordLabel"
            >Su contraseña actual</label
          >
          <input
            ta-input
            id="my-pin-password"
            type="password"
            autocomplete="current-password"
            formControlName="password"
            [error]="invalid('password')"
            [attr.aria-invalid]="invalid('password') ? 'true' : null"
          />
        </div>
        <button
          type="submit"
          [disabled]="submitting()"
          class="inline-flex h-11 w-full items-center justify-center rounded-[10px] bg-brand-500 px-5 text-sm font-medium text-brand-dark shadow-theme-xs hover:bg-brand-400 disabled:cursor-not-allowed disabled:bg-brand-200 dark:disabled:bg-brand-800"
        >
          {{ submitting() ? text.saving : text.save }}
        </button>
      </form>
    </div>
  `,
})
export class MyPinPage {
  private readonly pins = inject(PinService);

  protected readonly pinLength = PIN_LENGTH;
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly done = signal(false);

  protected readonly text = {
    description: $localize`:Descripción de la página del PIN@@admin.myPin.description:Con este PIN de ${PIN_LENGTH}:digits: dígitos entra a la caja. No lo comparta.`,
    format: $localize`:Error de validación@@admin.myPin.format:El PIN debe tener exactamente ${PIN_LENGTH}:digits: dígitos.`,
    trivial: $localize`:Error de validación@@admin.myPin.trivial:Ese PIN es muy fácil de adivinar. Evite números repetidos o seguidos.`,
    mismatch: $localize`:Error de validación@@admin.myPin.mismatch:Los PIN no coinciden.`,
    save: $localize`:Botón del PIN@@admin.myPin.save:Guardar PIN`,
    saving: $localize`:Botón del PIN mientras guarda@@admin.myPin.saving:Guardando…`,
  };

  protected readonly form = new FormGroup(
    {
      pin: new FormControl('', { nonNullable: true, validators: [pinRule] }),
      confirmation: new FormControl('', { nonNullable: true }),
      password: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required],
      }),
    },
    { validators: samePin },
  );

  protected invalid(field: 'pin' | 'password'): boolean {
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
    this.done.set(false);
    try {
      await this.pins.setMyPin(
        this.form.controls.pin.value,
        this.form.controls.password.value,
      );
      this.done.set(true);
      this.form.reset();
    } catch (error) {
      this.error.set(pinErrorMessage(error));
    } finally {
      this.submitting.set(false);
    }
  }
}

function pinErrorMessage(error: unknown): string {
  const code = error instanceof PinFailure ? error.code : 'NETWORK';
  switch (code) {
    case 'PIN_FORMAT':
      return $localize`:Error del PIN@@admin.myPin.error.format:El PIN debe tener exactamente ${PIN_LENGTH}:digits: dígitos.`;
    case 'PIN_TRIVIAL':
      return $localize`:Error del PIN@@admin.myPin.error.trivial:Ese PIN es muy fácil de adivinar. Elija otro.`;
    case 'INVALID_CREDENTIALS':
      return $localize`:Error del PIN@@admin.myPin.error.password:La contraseña actual no es correcta.`;
    case 'TOO_MANY_REQUESTS':
      return $localize`:Error del PIN@@admin.myPin.error.tooMany:Demasiados intentos. Espere un minuto y vuelva a intentar.`;
    case 'FORBIDDEN':
    case 'USER_NOT_FOUND':
      return $localize`:Error del PIN@@admin.myPin.error.forbidden:Su usuario no está activo en este comercio.`;
    default:
      return $localize`:Error del PIN@@admin.myPin.error.network:No pudimos conectar con el servidor. Revise su conexión e intente de nuevo.`;
  }
}
