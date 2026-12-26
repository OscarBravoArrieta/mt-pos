import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@mt-pos/shared-contracts';
import { AuthFailure } from './auth.service';

/** Mensaje para la persona; nunca revela si un correo tiene cuenta. */
export function authErrorMessage(error: unknown): string {
  const code = error instanceof AuthFailure ? error.code : 'NETWORK';
  switch (code) {
    case 'INVALID_CREDENTIALS':
      return $localize`:Error de ingreso@@admin.auth.invalidCredentials:Correo o contraseña incorrectos.`;
    case 'NO_TENANT_ACCESS':
      return $localize`:Error de ingreso@@admin.auth.noTenantAccess:Su usuario no tiene acceso a ningún comercio activo. Hable con el dueño del comercio.`;
    case 'INVALID_SESSION':
      return $localize`:Error de ingreso@@admin.auth.invalidSession:Su sesión terminó. Ingrese de nuevo.`;
    case 'ACTIVATION_INVALID':
      return $localize`:Error de activación@@admin.auth.activationInvalid:El enlace venció o ya se usó. Pida un enlace nuevo a quien lo invitó.`;
    case 'WEAK_PASSWORD':
      return $localize`:Error de activación@@admin.auth.weakPassword:La contraseña debe tener entre ${PASSWORD_MIN_LENGTH}:min: y ${PASSWORD_MAX_LENGTH}:max: caracteres.`;
    case 'TOO_MANY_REQUESTS':
      return $localize`:Error de ingreso@@admin.auth.tooManyRequests:Demasiados intentos. Espere un minuto y vuelva a intentar.`;
    default:
      return $localize`:Error de ingreso@@admin.auth.network:No pudimos conectar con el servidor. Revise su conexión e intente de nuevo.`;
  }
}
