/**
 * Cambios en las impresoras desde la interfaz (docs/specs/hardware.md §5).
 * Corre en el envoltorio nativo, que es quien decide: la interfaz no recibe
 * direcciones ni cambia nada sin una sesión abierta con PIN.
 */
import { newId } from '@mt-pos/shared-domain';
import { drawerPulseBytes } from './escpos';
import {
  type HardwarePort,
  type PrinterConfig,
  type PrinterConnection,
  PrinterError,
} from './hardware-port';
import {
  parsePrinterDraft,
  type PrinterDraft,
  type PrinterDraftError,
  PrinterDraftInvalid,
  type PrinterStore,
} from './printer-store';

/** Por qué no se abrió la sesión. Los códigos de PIN son los de la caja. */
export type PrinterUnlockFailure =
  'UNKNOWN_USER' | 'NO_PIN' | 'WRONG_PIN' | 'LOCKED' | 'NOT_ALLOWED';

export type PrinterAdminFailure =
  | PrinterUnlockFailure
  | PrinterDraftError
  /** La sesión venció: se pide el PIN otra vez. */
  | 'SESSION_EXPIRED'
  /** La impresora no recibió el pulso del cajón. */
  | 'PRINTER'
  /** Falló la base local, o no abrió. */
  | 'STORAGE';

export type PrinterAdminResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly failure: PrinterAdminFailure;
      /** Con `LOCKED`: hasta cuándo (ISO 8601). */
      readonly lockedUntil?: string;
    };

/** Impresora con su dirección: solo se entrega con la sesión abierta. */
export interface PrinterSettings {
  readonly id: string;
  readonly name: string;
  readonly profileId: string;
  readonly connection: PrinterConnection;
  readonly receipt: boolean;
  readonly opensDrawer: boolean;
}

export interface PrinterAdminUser {
  readonly id: string;
  readonly name: string;
}

/** Lo que usa la interfaz. Los fallos esperados llegan como resultado. */
export interface PrinterAdminPort {
  /** Usuarios de la caja con PIN, para elegir quién autoriza. */
  users(): Promise<PrinterAdminResult<readonly PrinterAdminUser[]>>;
  unlock(
    userId: string,
    pin: string,
  ): Promise<
    PrinterAdminResult<{
      readonly session: string;
      readonly printers: readonly PrinterSettings[];
    }>
  >;
  /** Guarda y devuelve la lista como quedó. */
  save(
    session: string,
    draft: PrinterDraft,
  ): Promise<PrinterAdminResult<readonly PrinterSettings[]>>;
  remove(
    session: string,
    printerId: string,
  ): Promise<PrinterAdminResult<readonly PrinterSettings[]>>;
  openDrawer(
    session: string,
    printerId: string,
  ): Promise<PrinterAdminResult<null>>;
  lock(session: string): Promise<PrinterAdminResult<null>>;
}

export const PRINTER_ADMIN_BRIDGE_KEY = 'mtPosPrinterAdmin';

/** Canales IPC de Electron. */
export const PRINTER_ADMIN_IPC = {
  users: 'printer-admin:users',
  unlock: 'printer-admin:unlock',
  save: 'printer-admin:save',
  remove: 'printer-admin:remove',
  openDrawer: 'printer-admin:open-drawer',
  lock: 'printer-admin:lock',
} as const;

/** Sin cambios durante este tiempo, se vuelve a pedir el PIN. */
export const PRINTER_SESSION_MS = 5 * 60_000;

export interface PrinterAdminOptions {
  readonly store: PrinterStore;
  readonly hardware: Pick<HardwarePort, 'print'>;
  readonly listUsers: () => Promise<readonly PrinterAdminUser[]>;
  /** Verifica el PIN y el permiso `update Printer`. `null` si autoriza. */
  readonly authorize: (
    userId: string,
    pin: string,
  ) => Promise<{
    readonly failure: PrinterUnlockFailure;
    readonly lockedUntil?: string;
  } | null>;
  /** Registra la apertura de prueba. Si lanza, el cajón no se abre. */
  readonly recordDrawerTest: (
    userId: string,
    printerId: string,
  ) => Promise<unknown>;
  /** Aplica la lista nueva sin reiniciar la caja. */
  readonly onChange: (printers: readonly PrinterConfig[]) => void;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

const toSettings = ({ profile, ...rest }: PrinterConfig): PrinterSettings => ({
  ...rest,
  profileId: profile.id,
});

export class PrinterAdmin implements PrinterAdminPort {
  /** Una sola sesión: abrir otra cierra la anterior. */
  private current: {
    readonly id: string;
    readonly userId: string;
    usedAtMs: number;
  } | null = null;

  constructor(private readonly options: PrinterAdminOptions) {}

  users() {
    return this.guard(async () => ok(await this.options.listUsers()));
  }

  unlock(userId: string, pin: string) {
    return this.guard(async () => {
      if (typeof userId !== 'string' || typeof pin !== 'string') {
        return { ok: false, failure: 'UNKNOWN_USER' } as const;
      }
      const denied = await this.options.authorize(userId, pin);
      if (denied) return { ok: false, ...denied } as const;
      const printers = await this.options.store.list();
      this.current = { id: newId(), userId, usedAtMs: this.nowMs() };
      return ok({
        session: this.current.id,
        printers: printers.map(toSettings),
      });
    });
  }

  save(session: string, draft: PrinterDraft) {
    return this.withSession(session, async (userId) => {
      await this.options.store.save(parsePrinterDraft(draft), userId);
      return ok(await this.reload());
    });
  }

  remove(session: string, printerId: string) {
    return this.withSession(session, async (userId) => {
      if (typeof printerId !== 'string') {
        throw new PrinterDraftInvalid('UNKNOWN_PRINTER');
      }
      await this.options.store.remove(printerId, userId);
      return ok(await this.reload());
    });
  }

  openDrawer(session: string, printerId: string) {
    return this.withSession(session, async (userId) => {
      const printer = (await this.options.store.list()).find(
        (p) => p.id === printerId && p.opensDrawer,
      );
      if (!printer) throw new PrinterDraftInvalid('UNKNOWN_PRINTER');
      await this.options.recordDrawerTest(userId, printer.id);
      await this.options.hardware.print(
        printer.id,
        drawerPulseBytes(printer.profile),
      );
      return ok(null);
    });
  }

  lock(session: string) {
    return this.guard(async () => {
      if (this.current?.id === session) this.current = null;
      return ok(null);
    });
  }

  private async reload(): Promise<readonly PrinterSettings[]> {
    const printers = await this.options.store.list();
    this.options.onChange(printers);
    return printers.map(toSettings);
  }

  private withSession<T>(
    session: string,
    run: (userId: string) => Promise<PrinterAdminResult<T>>,
  ): Promise<PrinterAdminResult<T>> {
    return this.guard(async () => {
      const current = this.current;
      const nowMs = this.nowMs();
      if (
        !current ||
        current.id !== session ||
        // Valor absoluto: atrasar el reloj no alarga la sesión.
        Math.abs(nowMs - current.usedAtMs) >= PRINTER_SESSION_MS
      ) {
        return { ok: false, failure: 'SESSION_EXPIRED' };
      }
      current.usedAtMs = nowMs;
      return run(current.userId);
    });
  }

  private async guard<T>(
    run: () => Promise<PrinterAdminResult<T>>,
  ): Promise<PrinterAdminResult<T>> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof PrinterDraftInvalid) {
        return { ok: false, failure: error.code };
      }
      this.options.onError?.(error);
      return {
        ok: false,
        failure: error instanceof PrinterError ? 'PRINTER' : 'STORAGE',
      };
    }
  }

  private nowMs(): number {
    return (this.options.now?.() ?? new Date()).getTime();
  }
}

const ok = <T>(value: T): PrinterAdminResult<T> => ({ ok: true, value });
