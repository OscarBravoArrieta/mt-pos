/**
 * Impresoras de la caja en la base local (docs/specs/hardware.md §5). Manda la
 * caja: la dirección depende del equipo y de su red, y se debe poder cambiar
 * sin internet. No viaja por sync.
 */
import type { LocalDatabase, LocalTransaction } from '@mt-pos/pos-sync';
import { newId } from '@mt-pos/shared-domain';
import type { PrinterConfig, PrinterConnection } from './hardware-port';
import { PRINTER_PROFILES } from './printer-profile';

/** Lo que se guarda de una impresora. Sin `id`, es una nueva. */
export interface PrinterDraft {
  readonly id?: string;
  readonly name: string;
  readonly profileId: string;
  readonly connection: PrinterConnection;
  readonly receipt: boolean;
  readonly opensDrawer: boolean;
}

export type PrinterDraftError =
  | 'INVALID_NAME'
  | 'INVALID_PROFILE'
  | 'INVALID_ADDRESS'
  | 'INVALID_PORT'
  | 'UNKNOWN_PRINTER';

export class PrinterDraftInvalid extends Error {
  override readonly name = 'PrinterDraftInvalid';
  constructor(readonly code: PrinterDraftError) {
    super(`Impresora inválida: ${code}`);
  }
}

export const DEFAULT_PRINTER_PORT = 9100;
const NAME_MAX = 60;

/**
 * `true` si es una IPv4 de la red del local (RFC 1918, enlace local) o de este
 * equipo. Solo IP escritas completas: un nombre de host podría resolver a una
 * dirección de internet y llevarse los tiquetes. Sin ceros a la izquierda, que
 * algunos sistemas leen en octal.
 */
export function isLocalNetworkAddress(host: string): boolean {
  const parts = host.split('.');
  if (
    parts.length !== 4 ||
    !parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)
  ) {
    return false;
  }
  const [a, b] = parts.map(Number);
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/** Valida lo que llega de la interfaz o de `printers.json`. */
export function parsePrinterDraft(input: unknown): PrinterDraft {
  const fail = (code: PrinterDraftError): never => {
    throw new PrinterDraftInvalid(code);
  };
  const raw = (input ?? {}) as Partial<Record<keyof PrinterDraft, unknown>>;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > NAME_MAX) fail('INVALID_NAME');
  const profile = PRINTER_PROFILES.find((p) => p.id === raw.profileId);
  if (!profile) return fail('INVALID_PROFILE');
  if (raw.id !== undefined && (typeof raw.id !== 'string' || !raw.id)) {
    fail('UNKNOWN_PRINTER');
  }
  return {
    ...(raw.id === undefined ? {} : { id: raw.id as string }),
    name,
    profileId: profile.id,
    connection: parseConnection(raw.connection),
    receipt: raw.receipt === true,
    opensDrawer: raw.opensDrawer === true,
  };
}

function parseConnection(input: unknown): PrinterConnection {
  const raw = (input ?? {}) as Record<string, unknown>;
  if (raw['kind'] === 'network') {
    const host = typeof raw['host'] === 'string' ? raw['host'].trim() : '';
    if (!isLocalNetworkAddress(host)) {
      throw new PrinterDraftInvalid('INVALID_ADDRESS');
    }
    const port = raw['port'] ?? DEFAULT_PRINTER_PORT;
    if (
      typeof port !== 'number' ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65_535
    ) {
      throw new PrinterDraftInvalid('INVALID_PORT');
    }
    return { kind: 'network', host, port };
  }
  if (
    raw['kind'] === 'windows-spooler' &&
    typeof raw['printerName'] === 'string' &&
    raw['printerName'].trim()
  ) {
    return { kind: 'windows-spooler', printerName: raw['printerName'].trim() };
  }
  throw new PrinterDraftInvalid('INVALID_ADDRESS');
}

interface PrinterRow extends Record<string, string | number | null> {
  id: string;
  name: string;
  profile_id: string;
  connection_kind: string;
  address: string;
  port: number | null;
  is_receipt: number;
  opens_drawer: number;
}

export class PrinterStore {
  constructor(
    private readonly db: LocalDatabase,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Impresoras configuradas, en el orden en que se agregaron. */
  async list(): Promise<readonly PrinterConfig[]> {
    const rows = await this.db.transaction((tx) =>
      tx.query<PrinterRow>(
        `SELECT id, name, profile_id, connection_kind, address, port,
                is_receipt, opens_drawer
         FROM printer WHERE deleted_at IS NULL ORDER BY rowid`,
        [],
      ),
    );
    return rows.flatMap((row) => {
      const profile = PRINTER_PROFILES.find((p) => p.id === row.profile_id);
      // Solo pasa si se retira un perfil: la impresora se configura de nuevo.
      if (!profile) return [];
      const connection: PrinterConnection =
        row.connection_kind === 'network'
          ? {
              kind: 'network',
              host: row.address,
              port: Number(row.port ?? DEFAULT_PRINTER_PORT),
            }
          : { kind: 'windows-spooler', printerName: row.address };
      return [
        {
          id: row.id,
          name: row.name,
          profile,
          connection,
          receipt: row.is_receipt === 1,
          opensDrawer: row.opens_drawer === 1,
        },
      ];
    });
  }

  /** Agrega o cambia una impresora ya validada. Devuelve su id. */
  async save(draft: PrinterDraft, userId: string | null): Promise<string> {
    return this.db.transaction(async (tx) => {
      if (draft.id !== undefined) {
        const found = await tx.query(
          'SELECT id FROM printer WHERE id = ? AND deleted_at IS NULL',
          [draft.id],
        );
        if (!found.length) throw new PrinterDraftInvalid('UNKNOWN_PRINTER');
      }
      const id = draft.id ?? newId();
      await this.write(tx, id, draft, userId);
      return id;
    });
  }

  /** Quita una impresora. Sus trabajos en cola fallan y quedan a la vista. */
  async remove(id: string, userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const at = this.now().toISOString();
      const removed = await tx.query(
        `UPDATE printer
         SET deleted_at = ?, updated_at = ?, updated_by = ?, is_receipt = 0
         WHERE id = ? AND deleted_at IS NULL RETURNING id`,
        [at, at, userId, id],
      );
      if (!removed.length) throw new PrinterDraftInvalid('UNKNOWN_PRINTER');
      // Si queda una sola, es la de tiquetes. Con varias elige una persona:
      // adivinar podría mandar los tiquetes a la cocina.
      await tx.execute(
        `UPDATE printer SET is_receipt = 1
         WHERE deleted_at IS NULL
           AND (SELECT COUNT(*) FROM printer WHERE deleted_at IS NULL) = 1`,
        [],
      );
    });
  }

  /**
   * Importa las impresoras de un archivo anterior, solo si la caja nunca ha
   * tenido una (cuentan las quitadas). Devuelve cuántas importó.
   */
  async importOnce(drafts: readonly PrinterDraft[]): Promise<number> {
    return this.db.transaction(async (tx) => {
      const any = await tx.query('SELECT id FROM printer LIMIT 1', []);
      if (any.length) return 0;
      for (const draft of drafts) {
        await this.write(tx, draft.id ?? newId(), draft, null);
      }
      return drafts.length;
    });
  }

  private async write(
    tx: LocalTransaction,
    id: string,
    draft: PrinterDraft,
    userId: string | null,
  ): Promise<void> {
    if (draft.receipt) {
      await tx.execute(
        'UPDATE printer SET is_receipt = 0 WHERE is_receipt = 1 AND id <> ?',
        [id],
      );
    }
    // Sin otra de tiquetes, esta lo es: la caja no se queda sin una por
    // desmarcar la casilla.
    const others = await tx.query(
      'SELECT id FROM printer WHERE is_receipt = 1 AND id <> ?',
      [id],
    );
    const receipt = draft.receipt || others.length === 0;
    const { connection } = draft;
    const [address, port] =
      connection.kind === 'network'
        ? [connection.host, connection.port]
        : connection.kind === 'windows-spooler'
          ? [connection.printerName, null]
          : [connection.address, null];
    await tx.execute(
      `INSERT INTO printer (id, name, profile_id, connection_kind, address,
                            port, is_receipt, opens_drawer, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         name = excluded.name, profile_id = excluded.profile_id,
         connection_kind = excluded.connection_kind,
         address = excluded.address, port = excluded.port,
         is_receipt = excluded.is_receipt, opens_drawer = excluded.opens_drawer,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      [
        id,
        draft.name,
        draft.profileId,
        connection.kind,
        address,
        port,
        receipt ? 1 : 0,
        draft.opensDrawer ? 1 : 0,
        userId,
        this.now().toISOString(),
      ],
    );
  }
}
