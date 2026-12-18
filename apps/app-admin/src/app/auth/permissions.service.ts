import { HttpClient } from '@angular/common/http';
import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import {
  type Action,
  type AppRule,
  createAppAbility,
  parseRules,
  type Subject,
} from '@mt-pos/shared-authz';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';

const ME_QUERY = '{ me { rules { action subject conditions inverted } } }';

/** Esperas antes de reintentar `me` tras una falla de red o del servidor. */
export const PERMISSIONS_RETRY_DELAYS_MS: readonly number[] = [
  2_000, 5_000, 15_000,
];

interface MeResponse {
  errors?: readonly unknown[];
  data?: {
    me?: {
      rules: {
        action: string[];
        subject: string[];
        conditions: string | null;
        inverted: boolean;
      }[];
    };
  } | null;
}

/**
 * Permisos de la persona (docs/arquitectura.md §5, «Permisos por rol»): las
 * reglas CASL de la consulta `me`, recargadas con cada token nuevo (al
 * ingresar, cambiar de comercio o refrescar). Sirven para ocultar lo que no
 * puede usar; la decisión final la toma el servidor.
 *
 * Sin reglas cargadas, nada está permitido. Si `me` falla (sin red, error
 * del servidor o `errors` de GraphQL, que llegan con HTTP 200), reintenta a
 * los `PERMISSIONS_RETRY_DELAYS_MS`, y cada `ready()` posterior vuelve a
 * preguntar: una falla pasajera no deja el menú vacío hasta el próximo token.
 * Reglas que no se entienden no se reintentan: el servidor diría lo mismo.
 */
@Injectable({ providedIn: 'root' })
export class PermissionsService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);

  private readonly rules = signal<readonly AppRule[]>([]);
  private loading: Promise<void> = Promise.resolve();
  /** Token con el que se cargaron (o se cargan) las reglas. */
  private loadingFor: string | null | undefined = undefined;
  /** La última carga falló por red o servidor: el próximo `ensure` reintenta. */
  private failed = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  readonly ability = computed(() => createAppAbility(this.rules()));

  constructor() {
    effect(() => {
      const token = this.auth.accessToken();
      // Solo un token nuevo recarga; los reintentos van por su cuenta.
      untracked(() => {
        if (token !== this.loadingFor) void this.ensure(token);
      });
    });
    inject(DestroyRef).onDestroy(() => this.cancelRetry());
  }

  /** `can` reactivo: se puede leer en plantillas y en `visible` del menú. */
  can(action: Action, subject: Subject): boolean {
    return this.ability().can(action, subject);
  }

  /**
   * Espera las reglas del token actual (para los guards de ruta). No depende
   * de que el `effect` ya haya corrido.
   */
  ready(): Promise<void> {
    return this.ensure(this.auth.accessToken());
  }

  private ensure(token: string | null): Promise<void> {
    if (token !== this.loadingFor) {
      this.attempt = 0;
    } else if (!this.failed) {
      return this.loading;
    }
    this.cancelRetry();
    this.loadingFor = token;
    this.failed = false;
    this.loading = this.load(token);
    return this.loading;
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private scheduleRetry(token: string): void {
    const delay = PERMISSIONS_RETRY_DELAYS_MS[this.attempt];
    if (delay === undefined) return; // Se agotaron: reintenta el próximo ready().
    this.attempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.loadingFor === token && this.failed) void this.ensure(token);
    }, delay);
  }

  private async load(token: string | null): Promise<void> {
    if (!token) {
      this.rules.set([]);
      return;
    }
    let response: MeResponse;
    try {
      response = await firstValueFrom(
        this.http.post<MeResponse>('/api/graphql', { query: ME_QUERY }),
      );
      if (response.errors?.length) throw new Error('me respondió con errors');
    } catch {
      // Sin red o error del servidor: sin permisos mientras se reintenta.
      if (token === this.loadingFor) {
        this.rules.set([]);
        this.failed = true;
        this.scheduleRetry(token);
      }
      return;
    }
    let rules: AppRule[];
    try {
      rules = parseRules(
        (response.data?.me?.rules ?? []).map((rule) => ({
          action: rule.action,
          subject: rule.subject,
          ...(rule.conditions
            ? { conditions: JSON.parse(rule.conditions) as unknown }
            : {}),
          ...(rule.inverted ? { inverted: true } : {}),
        })),
      );
    } catch {
      // Reglas que no se entienden (InvalidRuleError): sin permisos.
      rules = [];
    }
    // Una respuesta vieja (token anterior) no pisa a la nueva.
    if (token === this.loadingFor) {
      this.attempt = 0;
      this.rules.set(rules);
    }
  }
}

/** Guard de ruta: exige el permiso; si no lo tiene, manda al inicio. */
export function requirePermission(
  action: Action,
  subject: Subject,
): CanActivateFn {
  return async () => {
    const permissions = inject(PermissionsService);
    const router = inject(Router);
    await permissions.ready();
    return permissions.can(action, subject) ? true : router.parseUrl('/');
  };
}
