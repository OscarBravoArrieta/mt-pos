import { HttpClient } from '@angular/common/http';
import {
  computed,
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

interface MeResponse {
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
 * Sin reglas cargadas, nada está permitido.
 */
@Injectable({ providedIn: 'root' })
export class PermissionsService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);

  private readonly rules = signal<readonly AppRule[]>([]);
  private loading: Promise<void> = Promise.resolve();
  /** Token con el que se cargaron (o se cargan) las reglas. */
  private loadingFor: string | null | undefined = undefined;

  readonly ability = computed(() => createAppAbility(this.rules()));

  constructor() {
    effect(() => {
      const token = this.auth.accessToken();
      untracked(() => void this.ensure(token));
    });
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
      this.loadingFor = token;
      this.loading = this.load(token);
    }
    return this.loading;
  }

  private async load(token: string | null): Promise<void> {
    if (!token) {
      this.rules.set([]);
      return;
    }
    let rules: AppRule[] = [];
    try {
      const response = await firstValueFrom(
        this.http.post<MeResponse>('/api/graphql', { query: ME_QUERY }),
      );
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
      // Sin red, error del servidor o reglas que no se entienden
      // (InvalidRuleError): sin permisos en la interfaz.
      rules = [];
    }
    // Una respuesta vieja (token anterior) no pisa a la nueva.
    if (token === this.loadingFor) this.rules.set(rules);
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
