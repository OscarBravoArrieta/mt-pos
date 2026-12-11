import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { computed, inject, Injectable, signal } from '@angular/core';
import { Router } from '@angular/router';
import type {
  ActivateRequest,
  AuthSession,
  LoginRequest,
  SessionTenant,
  UserAuthErrorBody,
  UserAuthErrorCode,
} from '@mt-pos/shared-contracts';
import type { TaUser, TaUserSession } from '@mt-pos/shared-tailadmin';
import { firstValueFrom } from 'rxjs';

/** Rutas REST del login (docs/arquitectura.md §5, «Login de app-admin»). */
export const AUTH_API = '/api/auth';

/** Refresca el token de acceso este tiempo antes de que venza. */
export const REFRESH_AHEAD_MS = 60_000;
/** Espera antes de reintentar un refresh que perdió con otra pestaña. */
export const REFRESH_RETRY_MS = 400;

/** Error del login para la interfaz: `NETWORK` si no hubo respuesta útil. */
export class AuthFailure extends Error {
  constructor(readonly code: UserAuthErrorCode | 'NETWORK') {
    super(code);
  }
}

type SignedIn = Extract<AuthSession, { status: 'signed-in' }>;

/**
 * Sesión de app-admin.
 *
 * - El token de acceso (15 min) vive solo en memoria; nunca en localStorage.
 * - El refresh token va en una cookie httpOnly que este código no ve: el
 *   navegador la manda a `/api/auth/*`.
 * - Al abrir la app se intenta un refresh: si la cookie sigue viva, la
 *   persona entra sin escribir la contraseña.
 * - Antes de que venza el token se refresca solo. Si dos pestañas refrescan
 *   a la vez, la que pierde reintenta una vez con la cookie nueva.
 *
 * También es la sesión que muestra el header de TailAdmin (`TaUserSession`).
 */
@Injectable({ providedIn: 'root' })
export class AuthService implements TaUserSession {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);

  private readonly state = signal<AuthSession | null>(null);
  private restoring: Promise<AuthSession | null> | null = null;
  private refreshing: Promise<AuthSession> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Sesión actual, o `null` si no hay. */
  readonly session = this.state.asReadonly();
  readonly signedIn = computed(() => this.state()?.status === 'signed-in');
  readonly tenant = computed<SessionTenant | null>(() => {
    const s = this.state();
    return s?.status === 'signed-in' ? s.tenant : null;
  });
  /** Comercios para elegir (solo en `choose-tenant`). */
  readonly tenants = computed<readonly SessionTenant[]>(() => {
    const s = this.state();
    return s?.status === 'choose-tenant' ? s.tenants : [];
  });
  readonly user = computed<TaUser | null>(() => {
    const s = this.state();
    return s?.status === 'signed-in'
      ? { name: s.user.name, email: s.user.email }
      : null;
  });
  readonly signInPath = '/ingresar';

  /** Token para `Authorization: Bearer`, o `null`. */
  accessToken(): string | null {
    const s = this.state();
    return s?.status === 'signed-in' ? s.accessToken : null;
  }

  /**
   * Recupera la sesión con la cookie al abrir la app. Una sola vez por carga;
   * `null` si no hay cookie válida (sin error: es lo normal sin sesión).
   */
  restore(): Promise<AuthSession | null> {
    // Sin el reintento de `refresh()`: sin cookie, no hace esperar.
    this.restoring ??= this.post<AuthSession>('refresh', {}).then(
      (session) => this.accept(session),
      () => null,
    );
    return this.restoring;
  }

  async login(request: LoginRequest): Promise<AuthSession> {
    return this.accept(await this.post<AuthSession>('login', request));
  }

  async selectTenant(tenantId: string): Promise<AuthSession> {
    return this.accept(
      await this.post<AuthSession>('select-tenant', { tenantId }),
    );
  }

  /**
   * Rota la cookie y trae un token nuevo. Llamadas simultáneas comparten la
   * misma petición.
   */
  refresh(): Promise<AuthSession> {
    this.refreshing ??= this.refreshOnce().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  async activate(request: ActivateRequest): Promise<void> {
    await this.post<void>('activate', request);
  }

  /** Cierra la sesión en el servidor y en esta pestaña. */
  async logout(): Promise<void> {
    try {
      await this.post<void>('logout', {});
    } catch {
      // Sin red igual se limpia la sesión local; la cookie vence sola.
    }
    this.clear();
  }

  /** Para el header de TailAdmin. */
  signOut(): void {
    void this.logout().then(() => this.router.navigateByUrl(this.signInPath));
  }

  /** La sesión ya no sirve (p. ej. 401 tras un refresh fallido). */
  clear(): void {
    this.state.set(null);
    this.restoring = Promise.resolve(null);
    this.cancelTimer();
  }

  private async refreshOnce(): Promise<AuthSession> {
    try {
      return this.accept(await this.post<AuthSession>('refresh', {}));
    } catch (error) {
      if (!(error instanceof AuthFailure) || error.code !== 'INVALID_SESSION') {
        throw error;
      }
      // Otra pestaña pudo rotar la cookie un instante antes: reintenta una
      // vez, ya con la cookie nueva.
      await new Promise((resolve) => setTimeout(resolve, REFRESH_RETRY_MS));
      try {
        return this.accept(await this.post<AuthSession>('refresh', {}));
      } catch (retryError) {
        this.clear();
        throw retryError;
      }
    }
  }

  private accept(session: AuthSession): AuthSession {
    this.state.set(session);
    this.restoring = Promise.resolve(session);
    this.cancelTimer();
    if (session.status === 'signed-in') this.schedule(session);
    return session;
  }

  private schedule(session: SignedIn): void {
    const delay = Math.max(
      0,
      new Date(session.expiresAt).getTime() - Date.now() - REFRESH_AHEAD_MS,
    );
    this.timer = setTimeout(() => {
      this.timer = null;
      this.refresh().catch(() => {
        // Sin sesión: el guard o el interceptor mandan a ingresar.
      });
    }, delay);
  }

  private cancelTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    try {
      return await firstValueFrom(
        this.http.post<T>(`${AUTH_API}/${path}`, body, {
          withCredentials: true,
        }),
      );
    } catch (error) {
      throw toFailure(error);
    }
  }
}

const KNOWN_CODES: readonly UserAuthErrorCode[] = [
  'INVALID_CREDENTIALS',
  'NO_TENANT_ACCESS',
  'INVALID_SESSION',
  'ACTIVATION_INVALID',
  'WEAK_PASSWORD',
  'TOO_MANY_REQUESTS',
];

function toFailure(error: unknown): AuthFailure {
  if (error instanceof HttpErrorResponse) {
    const code = (error.error as Partial<UserAuthErrorBody> | null)?.code;
    if (code && KNOWN_CODES.includes(code)) return new AuthFailure(code);
    if (error.status === 429) return new AuthFailure('TOO_MANY_REQUESTS');
  }
  return new AuthFailure('NETWORK');
}
