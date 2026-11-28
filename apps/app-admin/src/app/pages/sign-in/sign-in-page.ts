import { Component } from '@angular/core';
import {
  AuthPageLayoutComponent,
  SignInContentComponent,
  SignInFormData,
} from '@mt-pos/shared-tailadmin';

/** Pantalla de ingreso. Solo presenta el formulario: aún no hay autenticación. */
@Component({
  selector: 'adm-sign-in-page',
  imports: [AuthPageLayoutComponent, SignInContentComponent],
  template: `
    <ta-auth-page-layout>
      <ta-sign-in-content (signIn)="onSignIn($event)" />
    </ta-auth-page-layout>
  `,
})
export class SignInPage {
  protected onSignIn(credentials: SignInFormData): void {
    // Pendiente: autenticación contra app-backend (JWT con tenantId, userId y
    // deviceId, sección 5 de docs/arquitectura.md). Las credenciales no se
    // guardan ni se registran.
    void credentials;
  }
}
