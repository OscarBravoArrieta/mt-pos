/**
 * Abrir el cajón sin una venta (docs/specs/hardware.md §6). Corre en el
 * envoltorio nativo, que es quien decide: comprueba el PIN, registra la
 * apertura y solo entonces envía el pulso, una sola vez.
 */
import {
  DRAWER_NOTE_MAX_LENGTH,
  DRAWER_REASONS,
  type DrawerReason,
} from '@mt-pos/shared-contracts';
import { drawerPulseBytes } from './escpos';
import type { HardwarePort } from './hardware-port';
import type { PrinterAdminUser, PrinterUnlockFailure } from './printer-admin';

/** Motivos que elige una persona; `PRINTER_TEST` lo pone la prueba. */
export type DrawerUserReason = Exclude<DrawerReason, 'PRINTER_TEST'>;

export interface DrawerRequest {
  readonly userId: string;
  readonly pin: string;
  /** Impresora que tiene el cajón. */
  readonly printerId: string;
  readonly reason: DrawerUserReason;
  /** Obligatoria con `OTHER`. */
  readonly note: string | null;
}

export type DrawerFailure =
  | PrinterUnlockFailure
  | 'INVALID_REASON'
  /** Esa impresora no existe o no tiene cajón. */
  | 'NO_DRAWER'
  /** Quedó registrada, pero la impresora no confirmó el pulso. */
  | 'PRINTER'
  /** No se pudo registrar: el cajón no se abrió. */
  | 'STORAGE';

export type DrawerResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly failure: DrawerFailure;
      /** Con `LOCKED`: hasta cuándo (ISO 8601). */
      readonly lockedUntil?: string;
    };

/** Lo que usa la interfaz. Los fallos esperados llegan como resultado. */
export interface CashDrawerPort {
  /** Usuarios de la caja con PIN, para elegir quién abre. */
  users(): Promise<DrawerResult<readonly PrinterAdminUser[]>>;
  open(request: DrawerRequest): Promise<DrawerResult<null>>;
}

export const CASH_DRAWER_BRIDGE_KEY = 'mtPosCashDrawer';

/** Canales IPC de Electron. */
export const CASH_DRAWER_IPC = {
  users: 'cash-drawer:users',
  open: 'cash-drawer:open',
} as const;

export interface CashDrawerOptions {
  readonly hardware: HardwarePort;
  readonly listUsers: () => Promise<readonly PrinterAdminUser[]>;
  /** Verifica el PIN y el permiso `create CashMovement`. `null` si autoriza. */
  readonly authorize: (
    userId: string,
    pin: string,
  ) => Promise<{
    readonly failure: PrinterUnlockFailure;
    readonly lockedUntil?: string;
  } | null>;
  /** Guarda la apertura y su evento. Si lanza, el cajón no se abre. */
  readonly record: (opening: {
    readonly userId: string;
    readonly printerId: string;
    readonly reason: DrawerReason;
    readonly note: string | null;
  }) => Promise<unknown>;
  readonly onError?: (error: unknown) => void;
}

/**
 * Abre el cajón de la caja para un hecho que **ya quedó registrado** (una
 * entrada o salida de efectivo). Envía el pulso una sola vez. Con varios
 * cajones, usa el de la impresora de tiquetes.
 */
export async function openRegisterDrawer(
  hardware: HardwarePort,
): Promise<'opened' | 'none'> {
  const drawers = (await hardware.listPrinters()).filter((p) => p.opensDrawer);
  const printer = drawers.find((p) => p.receipt) ?? drawers[0];
  if (!printer) return 'none';
  await hardware.print(printer.id, drawerPulseBytes(printer.profile));
  return 'opened';
}

export class CashDrawer implements CashDrawerPort {
  constructor(private readonly options: CashDrawerOptions) {}

  async users(): Promise<DrawerResult<readonly PrinterAdminUser[]>> {
    try {
      return { ok: true, value: await this.options.listUsers() };
    } catch (error) {
      return this.fail('STORAGE', error);
    }
  }

  async open(request: DrawerRequest): Promise<DrawerResult<null>> {
    // Viene de la interfaz por IPC: los tipos no están garantizados.
    const { userId, pin, printerId, reason } = request ?? {};
    if (typeof userId !== 'string' || typeof pin !== 'string') {
      return { ok: false, failure: 'UNKNOWN_USER' };
    }
    const note =
      typeof request.note === 'string' ? request.note.trim() || null : null;
    if (
      !DRAWER_REASONS.includes(reason) ||
      (reason as DrawerReason) === 'PRINTER_TEST' ||
      (reason === 'OTHER' && note === null) ||
      (note?.length ?? 0) > DRAWER_NOTE_MAX_LENGTH
    ) {
      return { ok: false, failure: 'INVALID_REASON' };
    }
    const { hardware, authorize, record } = this.options;
    let pulse: Uint8Array;
    try {
      const printer = (await hardware.listPrinters()).find(
        (p) => p.id === printerId && p.opensDrawer,
      );
      if (!printer) return { ok: false, failure: 'NO_DRAWER' };
      pulse = drawerPulseBytes(printer.profile);
      const denied = await authorize(userId, pin);
      if (denied) return { ok: false, ...denied };
      await record({ userId, printerId, reason, note });
    } catch (error) {
      return this.fail('STORAGE', error);
    }
    try {
      await hardware.print(printerId, pulse);
      return { ok: true, value: null };
    } catch (error) {
      return this.fail('PRINTER', error);
    }
  }

  private fail(failure: DrawerFailure, error: unknown) {
    this.options.onError?.(error);
    return { ok: false, failure } as const;
  }
}
