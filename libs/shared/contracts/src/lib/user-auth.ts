/**
 * Login de personas en app-admin (docs/arquitectura.md §5, «Login de
 * app-admin»). REST en `/api/auth/*`:
 *
 * | Ruta                      | Cuerpo                 | Cookie de refresh  |
 * | ------------------------- | ---------------------- | ------------------ |
 * | `POST login`              | `LoginRequest`         | la pone            |
 * | `POST select-tenant`      | `SelectTenantRequest`  | la rota            |
 * | `POST refresh`            | —                      | la rota            |
 * | `POST logout`             | —                      | la borra           |
 * | `POST activate`           | `ActivateRequest`      | —                  |
 *
 * Las cuatro primeras responden `AuthSession`. El refresh token nunca viaja
 * en el cuerpo: solo en una cookie httpOnly que JavaScript no puede leer.
 */

export interface LoginRequest {
  readonly email: string;
  readonly password: string;
  /** «Mantener la sesión»: cookie de 30 días; si no, se cierra con el navegador. */
  readonly keepLoggedIn: boolean;
}

export interface SelectTenantRequest {
  readonly tenantId: string;
}

export interface ActivateRequest {
  /** Lo que viene después de `#` en el enlace de activación. */
  readonly token: string;
  readonly password: string;
}

export interface SessionUser {
  readonly name: string;
  readonly email: string;
}

export interface SessionTenant {
  readonly id: string;
  readonly name: string;
  /** `SUSPENDED`: app-admin abre, con aviso; las cajas no sincronizan. */
  readonly suspended: boolean;
}

/**
 * - `signed-in`: con comercio elegido y token de acceso (15 min, en memoria).
 * - `choose-tenant`: la persona pertenece a varios comercios; debe elegir uno
 *   con `select-tenant` antes de recibir token.
 */
export type AuthSession =
  | {
      readonly status: 'signed-in';
      readonly user: SessionUser;
      readonly tenant: SessionTenant;
      readonly accessToken: string;
      /** ISO 8601. */
      readonly expiresAt: string;
    }
  | {
      readonly status: 'choose-tenant';
      readonly user: SessionUser;
      readonly tenants: readonly SessionTenant[];
    };

/**
 * `code` del cuerpo de error (HTTP 400, 401 o 429). Nunca dice si un correo
 * existe: credenciales malas y cuenta sin activar responden igual.
 */
export type UserAuthErrorCode =
  | 'INVALID_CREDENTIALS' // correo o contraseña errados (401)
  | 'NO_TENANT_ACCESS' // la persona no tiene comercios activos (403)
  | 'INVALID_SESSION' // no hay refresh válido: volver a ingresar (401)
  | 'ACTIVATION_INVALID' // enlace vencido, usado o inexistente (400)
  | 'WEAK_PASSWORD' // menos de 10 caracteres o más de 128 (400)
  | 'TOO_MANY_REQUESTS'; // límite de intentos (429)

export interface UserAuthErrorBody {
  readonly code: UserAuthErrorCode;
}

/** Política de contraseñas: la valida el backend y la muestra app-admin. */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Errores de `setMyPin` y `resetUserPin` (GraphQL, `extensions.code`). El PIN
 * de la caja: 6 dígitos, no trivial (docs/arquitectura.md §5).
 */
export type PinErrorCode =
  | 'PIN_FORMAT' // no son 6 dígitos
  | 'PIN_TRIVIAL' // repetido, en escalera o un patrón corto
  | 'INVALID_CREDENTIALS' // contraseña actual errada
  | 'USER_NOT_FOUND' // resetUserPin: usuario desconocido
  | 'FORBIDDEN' // sin persona en la sesión, o usuario inactivo
  | 'TOO_MANY_REQUESTS'; // límite de intentos
