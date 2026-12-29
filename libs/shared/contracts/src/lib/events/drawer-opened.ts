import type { SyncEventDraft } from '../sync-event';

export const DRAWER_OPENED = 'DrawerOpened' as const;

/** Motivos de una apertura sin venta. Se pueden agregar, nunca renombrar. */
export const DRAWER_REASONS = [
  /** Dar cambio (sencillo) sin vender. */
  'GIVE_CHANGE',
  /** Corregir un vuelto mal entregado. */
  'FIX_CHANGE',
  /** Contar el efectivo. */
  'COUNT_CASH',
  /** Probar el cajón desde la configuración de impresoras. */
  'PRINTER_TEST',
  /** Otro: exige `note`. */
  'OTHER',
] as const;
export type DrawerReason = (typeof DRAWER_REASONS)[number];

/** Largo máximo de `DrawerOpenedPayload.note`. */
export const DRAWER_NOTE_MAX_LENGTH = 200;

/**
 * Se pidió abrir el cajón sin una venta. Se registra **antes** de enviar el
 * pulso: si la impresora falla, queda el intento. Hecho inmutable (regla 2).
 */
export type DrawerOpenedPayload = {
  readonly openingId: string;
  readonly userId: string;
  /** `null` mientras la caja no maneje turnos. */
  readonly shiftId: string | null;
  readonly reason: DrawerReason;
  /** Lo que escribió la persona; obligatoria con `OTHER`. */
  readonly note: string | null;
};

export type DrawerOpenedEvent = SyncEventDraft<
  typeof DRAWER_OPENED,
  DrawerOpenedPayload
>;
