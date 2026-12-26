import { Component, EventEmitter, Input, Output } from '@angular/core';
import { SignInFormFieldsComponent } from './form.component';
import { SignInHeaderComponent } from './header.component';
import { SignInFormData } from './schema';

/**
 * Contenido de la pantalla de ingreso (adaptado de TailAdmin).
 * Solo presenta el formulario: la app decide qué hacer con `signIn`.
 */
@Component({
  selector: 'ta-sign-in-content',
  imports: [SignInHeaderComponent, SignInFormFieldsComponent],
  templateUrl: './sign-in.component.html',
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
export class SignInContentComponent {
  @Input() className = '';
  /** La app lo pone en `true` mientras valida las credenciales. */
  @Input() submitting = false;
  /** Error del ingreso (credenciales, red…), ya traducido por la app. */
  @Input() errorMessage: string | null = null;
  @Output() readonly signIn = new EventEmitter<SignInFormData>();
}
