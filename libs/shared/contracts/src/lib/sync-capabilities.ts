/**
 * Capacidades que el servidor anuncia en `syncServerInfo`
 * (docs/arquitectura.md §5, «Capacidades del servidor»).
 *
 * Todo campo opcional nuevo que la caja pida al servidor o le envíe se
 * anuncia aquí. La caja solo lo usa si el servidor lo anunció: así una caja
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
] as const;

export type SyncCapability = (typeof SYNC_CAPABILITIES)[number];
