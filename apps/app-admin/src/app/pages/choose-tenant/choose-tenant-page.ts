import { Component, inject, OnInit, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import type { SessionTenant } from '@mt-pos/shared-contracts';
import { AuthPageLayoutComponent } from '@mt-pos/shared-tailadmin';
import { authErrorMessage } from '../../auth/auth-messages';
import { safeReturnUrl } from '../../auth/auth.guard';
import { AuthService } from '../../auth/auth.service';

/** Elección de comercio para quien pertenece a varios. */
@Component({
  selector: 'adm-choose-tenant-page',
  imports: [AuthPageLayoutComponent],
  template: `
    <ta-auth-page-layout>
      <div class="flex w-full flex-1 flex-col lg:w-1/2">
        <div
          class="mx-auto flex w-full max-w-md flex-1 flex-col justify-center"
        >
          <div class="mb-5 sm:mb-8">
            <h1
              class="mb-2 text-title-sm font-semibold text-gray-800 sm:text-title-md dark:text-white/90"
              i18n="Título de la elección de comercio@@admin.chooseTenant.title"
            >
              Elija el comercio
            </h1>
            <p
              class="text-sm text-gray-500 dark:text-gray-400"
              i18n="
                Descripción de la elección de
                comercio@@admin.chooseTenant.description"
            >
              Su usuario tiene acceso a varios comercios. Podrá cambiar de
              comercio sin volver a ingresar.
            </p>
          </div>
          @if (error()) {
            <div
              role="alert"
              class="mb-5 rounded-[10px] border border-red-500/30 bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-500/15 dark:text-red-400"
            >
              {{ error() }}
            </div>
          }
          <ul class="space-y-3">
            @for (tenant of tenants(); track tenant.id) {
              <li>
                <button
                  type="button"
                  [disabled]="choosing() !== null"
                  (click)="choose(tenant)"
                  class="flex w-full items-center justify-between rounded-[10px] border border-gray-300 bg-white px-4 py-3 text-start text-sm font-medium text-gray-800 shadow-theme-xs transition-colors hover:border-brand-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-700 dark:bg-gray-900 dark:text-white/90"
                >
                  <span>{{ tenant.name }}</span>
                  @if (tenant.suspended) {
                    <span
                      class="text-xs font-normal text-orange-600 dark:text-orange-400"
                      i18n="
                        Marca de comercio
                        suspendido@@admin.chooseTenant.suspended"
                      >Suspendido</span
                    >
                  }
                </button>
              </li>
            }
          </ul>
        </div>
      </div>
    </ta-auth-page-layout>
  `,
})
export class ChooseTenantPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly tenants = signal<readonly SessionTenant[]>([]);
  protected readonly choosing = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    const session = await this.auth.restore();
    if (session?.status !== 'choose-tenant') {
      // Sin sesión, o ya con comercio elegido: lo resuelve el ingreso.
      await this.router.navigateByUrl(
        session ? this.returnUrl() : this.auth.signInPath,
      );
      return;
    }
    this.tenants.set(session.tenants);
  }

  protected async choose(tenant: SessionTenant): Promise<void> {
    this.choosing.set(tenant.id);
    this.error.set(null);
    try {
      await this.auth.selectTenant(tenant.id);
      await this.router.navigateByUrl(this.returnUrl());
    } catch (error) {
      this.error.set(authErrorMessage(error));
    } finally {
      this.choosing.set(null);
    }
  }

  private returnUrl(): string {
    return safeReturnUrl(this.route.snapshot.queryParamMap.get('volver'));
  }
}
