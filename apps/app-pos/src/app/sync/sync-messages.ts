import { PairingFailure, SyncStatus } from '@mt-pos/pos-sync';

/** Mensaje para el cajero cuando el emparejamiento falla. */
export function pairingFailureMessage(failure: PairingFailure): string {
  switch (failure) {
    case 'INVALID_FORMAT':
      return $localize`:Error de emparejamiento@@pos.pairing.invalidFormat:El código tiene 8 letras o números, por ejemplo ABCD-2345.`;
    case 'INVALID_CODE':
      return $localize`:Error de emparejamiento@@pos.pairing.invalidCode:El código no es válido o ya venció. Pida uno nuevo a la persona que administra el comercio.`;
    case 'STALE_LOCAL_DATA':
      return $localize`:Error de emparejamiento@@pos.pairing.staleLocalData:Esta caja tiene una copia vieja de sus datos y no puede volver como esta terminal. Llame a soporte para enrolarla como terminal nueva.`;
    case 'OFFLINE':
      return $localize`:Error de emparejamiento@@pos.pairing.offline:No hay conexión con el servidor. Revise la red e intente de nuevo.`;
    case 'SERVER':
      return $localize`:Error de emparejamiento@@pos.pairing.server:El servidor no pudo emparejar la caja. Intente de nuevo en unos minutos.`;
    case 'UNAVAILABLE':
      return $localize`:Error de emparejamiento@@pos.pairing.unavailable:Esta caja no puede emparejarse todavía. Llame a soporte.`;
  }
}

/**
 * Texto corto del indicador de sync, o `null` si todo está al día. Sin red la
 * caja sigue vendiendo: solo se avisa cuántas operaciones esperan.
 */
export function syncStatusMessage(status: SyncStatus): string | null {
  // Sin su primera descarga la caja no vende (docs/arquitectura.md §2). Un
  // problema pasajero no puede tapar eso: «sin conexión» o «sigue vendiendo»
  // harían creer al cajero que puede cobrar.
  if (status.paired && !status.ready && status.problem !== null) {
    switch (status.problem) {
      case 'offline':
      case 'server':
      case 'auth':
      case 'suspended':
        return $localize`:Estado de sync@@pos.sync.initialPullBlocked:La caja aún no termina de descargar sus datos del servidor y no puede vender todavía. Se reintentará sola.`;
    }
  }
  switch (status.problem) {
    case null:
      return status.paired && !status.ready
        ? $localize`:Estado de sync@@pos.sync.enrolling:Caja emparejada. Descargando sus datos del servidor…`
        : null;
    case 'stale-local-data':
      return $localize`:Estado de sync@@pos.sync.staleLocalData:Esta caja tiene datos restaurados de una copia vieja y no puede vender: repetiría números de factura. Llame a soporte.`;
    case 'not-paired':
      return $localize`:Estado de sync@@pos.sync.notPaired:Esta caja no está emparejada. Las ventas se guardan aquí hasta emparejarla.`;
    case 'pairing-required':
      return $localize`:Estado de sync@@pos.sync.pairingRequired:El servidor ya no reconoce esta caja. Emparéjela de nuevo; las ventas pendientes se conservan.`;
    case 'credential-unreadable':
      return $localize`:Estado de sync@@pos.sync.credentialUnreadable:Este equipo no puede leer la credencial de la caja. Llame a soporte para emparejarla de nuevo; las ventas pendientes se conservan.`;
    case 'credential-busy':
      return $localize`:Estado de sync@@pos.sync.credentialBusy:Este equipo no pudo leer la credencial de la caja por un momento (archivo en uso). Se reintentará sola; las ventas pendientes se conservan.`;
    case 'credential-blocked':
      return $localize`:Estado de sync@@pos.sync.credentialBlocked:Este equipo lleva varios minutos sin poder leer la credencial de la caja (archivo en uso o sin permisos). Revise el antivirus o los permisos del archivo; si sigue, llame a soporte. Las ventas pendientes se conservan.`;
    case 'suspended':
      return $localize`:Estado de sync@@pos.sync.suspended:El comercio está suspendido. La caja sigue vendiendo; ${status.pending}:pending: operaciones se enviarán cuando se reactive.`;
    case 'auth':
      return $localize`:Estado de sync@@pos.sync.auth:El servidor rechazó la sesión de la caja. Se reintentará en unos minutos.`;
    case 'offline':
      return $localize`:Estado de sync@@pos.sync.offline:Sin conexión. ${status.pending}:pending: operaciones esperan para enviarse.`;
    case 'server':
      return $localize`:Estado de sync@@pos.sync.server:El servidor no responde bien. ${status.pending}:pending: operaciones esperan para enviarse.`;
    case 'not-configured':
      return $localize`:Estado de sync@@pos.sync.notConfigured:Falta la dirección del servidor en esta caja. Llame a soporte.`;
    case 'local-db':
      return $localize`:Estado de sync@@pos.sync.localDb:No se pudo abrir la base de datos local. Llame a soporte.`;
  }
}
