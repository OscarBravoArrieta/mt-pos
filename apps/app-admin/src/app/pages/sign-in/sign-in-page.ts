import { Component, inject, OnInit, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
  AuthPageLayoutComponent,
  SignInContentComponent,
  SignInFormData,
} from '@mt-pos/shared-tailadmin';
import { authErrorMessage } from '../../auth/auth-messages';
import { CHOOSE_TENANT_PATH, safeReturnUrl } from '../../auth/auth.guard';
import { AuthService } from '../../auth/auth.service';

/**
 * Pantalla de ingreso. Si la cookie de sesión sigue viva, entra sin pedir la
 * contraseña. La contraseña no se guarda ni se registra.
 */
@Component({
  selector: 'adm-sign-in-page',
  imports: [AuthPageLayoutComponent, SignInContentComponent],
  template: `
    <ta-auth-page-layout>
      <ta-sign-in-content
        [submitting]="submitting()"
        [errorMessage]="error()"
        (signIn)="onSignIn($event)"
      />
    </ta-auth-page-layout>
  `,
})
export class SignInPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    const session = await this.auth.restore();
    if (session) await this.continue(session.status);
  }

  protected async onSignIn(credentials: SignInFormData): Promise<void> {
    this.submitting.set(true);
    this.error.set(null);
    try {
      const session = await this.auth.login(credentials);
      await this.continue(session.status);
    } catch (error) {
      this.error.set(authErrorMessage(error));
    } finally {
      this.submitting.set(false);
    }
  }

  private continue(status: 'signed-in' | 'choose-tenant'): Promise<boolean> {
    const back = this.route.snapshot.queryParamMap.get('volver');
    return status === 'signed-in'
      ? this.router.navigateByUrl(safeReturnUrl(back))
      : this.router.navigate([CHOOSE_TENANT_PATH], {
          queryParams: back ? { volver: back } : {},
        });
  }
}
