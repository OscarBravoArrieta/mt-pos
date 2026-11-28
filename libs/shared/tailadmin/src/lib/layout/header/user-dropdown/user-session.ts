import { InjectionToken, Provider, Signal, signal } from '@angular/core';

/** Datos del usuario que muestra el menú del header. */
export interface TaUser {
  name: string;
  email: string;
}

/**
 * Sesión que consume el header de TailAdmin. La app la implementa con su
 * autenticación real; esta librería no sabe cómo se inicia ni se cierra sesión.
 */
export interface TaUserSession {
  /** Usuario actual, o `null` si no hay sesión. */
  readonly user: Signal<TaUser | null>;
  /** Ruta de la pantalla de ingreso. */
  readonly signInPath: string;
  signOut(): void;
}

export const TA_USER_SESSION = new InjectionToken<TaUserSession>(
  'TA_USER_SESSION',
  {
    factory: () => ({
      user: signal(null),
      signInPath: '/ingresar',
      signOut: () => undefined,
    }),
  },
);

/** Registra la sesión que muestra el header (en `app.config.ts`). */
export function provideUserSession(session: TaUserSession): Provider {
  return { provide: TA_USER_SESSION, useValue: session };
}
