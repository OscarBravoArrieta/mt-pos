import { CASH_MOVEMENT_RECORDED } from './events/cash-movement-recorded';
import { SHIFT_CLOSED, SHIFT_OPENED } from './events/cash-shift';
import { DRAWER_OPENED } from './events/drawer-opened';

/**
 * Capacidades que el servidor anuncia en `syncServerInfo`
 * (docs/arquitectura.md §5, «Capacidades del servidor»).
 *
 * Todo campo opcional o tipo de evento nuevo que la caja pida al servidor o
 * le envíe se anuncia aquí. La caja solo lo usa si el servidor lo anunció: así una caja
 * nueva sigue sincronizando y emparejándose contra un backend anterior, y no
 * hace falta desplegar el backend antes que las cajas (regla 12).
 *
 * Viajan como texto, no como enum de GraphQL: una caja anterior ignora una
 * capacidad que no conoce en vez de fallar.
 */
export const SYNC_CAPABILITIES = [
  /** `syncPush` y `syncPull` devuelven `lastReceivedSeq`. */
  'lastReceivedSeq',
  /** `pairDevice` acepta `lastLocalSeq` y rechaza una base desactualizada. */
  'pairingLastLocalSeq',
  /**
   * `syncPush` y `syncPull` devuelven `staleClearedAt`: soporte desbloqueó
   * una caja marcada como base vieja.
   */
  'staleBaseClearance',
  /** `syncPush` aplica el evento `DrawerOpened`. */
  'drawerOpened',
  /**
   * `syncPush` aplica `ShiftOpened` y `ShiftClosed` (este último la caja lo
   * envía solo con `cashMovements`). La primera vez que la caja la ve, empieza a manejar turnos (docs/specs/turnos.md).
   */
  'cashShifts',
  /**
   * `syncPush` aplica `CashMovementRecorded` y acepta un `ShiftClosed` con
   * efectivo esperado negativo (salió más de lo que había).
   */
  'cashMovements',
] as const;

export type SyncCapability = (typeof SYNC_CAPABILITIES)[number];

/**
 * Tipos de evento que la caja retiene en el outbox hasta que el servidor
 * anuncie su capacidad: un backend anterior los dejaría `REJECTED` para
 * siempre (`UNSUPPORTED_EVENT_TYPE`). Todo tipo de evento nuevo va aquí; los
 * que no están (`SaleCompleted`) los aplica cualquier backend en servicio.
 */
export const EVENT_CAPABILITIES: Readonly<Record<string, SyncCapability>> = {
  [DRAWER_OPENED]: 'drawerOpened',
  [SHIFT_OPENED]: 'cashShifts',
  // Espera a los movimientos, no solo a los turnos: su efectivo esperado puede
  // ser negativo, y un backend sin `cashMovements` lo rechazaría para siempre.
  [SHIFT_CLOSED]: 'cashMovements',
  [CASH_MOVEMENT_RECORDED]: 'cashMovements',
};
