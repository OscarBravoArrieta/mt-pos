/**
 * Ganchos de la prueba e2e de la caja Android, solo en el build
 * `mobile-development`. La prueba los llama por el depurador remoto del
 * WebView (DevTools sobre adb): vender como lo hará la pantalla de venta y
 * leer la base local para comprobar. No exponen la credencial ni el token.
 */
import type { MobileRuntime } from '@mt-pos/pos-mobile-runtime';
import {
  completeSale,
  findCompletedSale,
  openShift,
  type CompletedSale,
  type ConfirmedSale,
} from '@mt-pos/pos-feature-sale';
import { newId } from '@mt-pos/shared-domain';
import { appendToOutbox, type SqlValue } from '@mt-pos/pos-sync';

export const E2E_HOOKS_KEY = '__mtPosE2e';

export interface E2eSaleInput {
  /** Para probar un reintento; sin él, se genera uno como lo hará la pantalla. */
  readonly saleId?: string;
  readonly cashierId: string;
  readonly variantId: string;
  readonly paymentMethodId: string;
  readonly quantity: string;
}

export interface E2eHooks {
  /** Abre un turno con base 0, sin PIN (la pantalla se prueba aparte). */
  openShift(userId: string): Promise<void>;
  sell(input: E2eSaleInput): Promise<CompletedSale>;
  /** La consulta que hará la pantalla al arrancar con un cobro en el aire. */
  findSale(saleId: string): Promise<ConfirmedSale | null>;
  query(sql: string, params?: SqlValue[]): Promise<readonly unknown[]>;
  /**
   * Toma el consecutivo y escribe un evento en el outbox, y luego falla:
   * comprueba en el plugin real que el rollback deshace los dos (reglas 4 y 6).
   */
  failAfterNumbering(): Promise<string>;
  /**
   * Toma el consecutivo, escribe un evento y una línea de una venta que no
   * existe, con la llave foránea diferida: falla el COMMIT mismo, como con el
   * disco lleno. SQLite deja la transacción abierta y Android cree que se
   * cerró; la caja debe seguir operando sin reiniciar.
   */
  failAtCommit(): Promise<string>;
  /** Un ciclo de sync ya, sin esperar el siguiente. */
  syncNow(): Promise<void>;
}

export function exposeE2eHooks(runtime: MobileRuntime): void {
  const database = async () => {
    const db = await runtime.db;
    if (!db) throw new Error('La base local no abrió');
    return db;
  };
  const hooks: E2eHooks = {
    openShift: async (userId) => {
      await openShift(
        await database(),
        { now: () => new Date() },
        { userId, openingCash: '0' },
      );
    },
    sell: async (input) => {
      const db = await database();
      const [config] = await db.transaction((tx) =>
        tx.query<{ terminal_id: string }>(
          'SELECT terminal_id FROM terminal_config WHERE id = 1',
          [],
        ),
      );
      if (!config) throw new Error('La caja no está enrolada');
      return completeSale(
        db,
        { terminalId: config.terminal_id, now: () => new Date() },
        {
          saleId: input.saleId ?? newId(),
          cashierId: input.cashierId,
          lines: [{ variantId: input.variantId, quantity: input.quantity }],
          payment: { paymentMethodId: input.paymentMethodId },
        },
      );
    },
    findSale: async (saleId) => findCompletedSale(await database(), saleId),
    query: async (sql, params = []) => {
      const db = await database();
      return db.transaction((tx) => tx.query(sql, params));
    },
    failAfterNumbering: async () => {
      const db = await database();
      try {
        await db.transaction(async (tx) => {
          const [config] = await tx.query<{ terminal_id: string }>(
            'SELECT terminal_id FROM terminal_config WHERE id = 1',
            [],
          );
          await tx.query(
            `UPDATE numbering_cursor SET next_number = next_number + 1
              WHERE document_type = 'POS_EQUIVALENT'
              RETURNING next_number - 1 AS number`,
            [],
          );
          await appendToOutbox(
            tx,
            { terminalId: config?.terminal_id ?? '', now: () => new Date() },
            {
              eventType: 'E2eProbe',
              aggregateType: 'Probe',
              aggregateId: crypto.randomUUID(),
              payload: { probe: true },
            },
          );
          throw new Error('falla provocada por la prueba');
        });
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      return 'no falló';
    },
    failAtCommit: async () => {
      const db = await database();
      try {
        await db.transaction(async (tx) => {
          await tx.execute('PRAGMA defer_foreign_keys = ON', []);
          const [config] = await tx.query<{ terminal_id: string }>(
            'SELECT terminal_id FROM terminal_config WHERE id = 1',
            [],
          );
          await tx.query(
            `UPDATE numbering_cursor SET next_number = next_number + 1
              WHERE document_type = 'POS_EQUIVALENT'
              RETURNING next_number - 1 AS number`,
            [],
          );
          await appendToOutbox(
            tx,
            { terminalId: config?.terminal_id ?? '', now: () => new Date() },
            {
              eventType: 'E2eProbe',
              aggregateType: 'Probe',
              aggregateId: crypto.randomUUID(),
              payload: { probe: true },
            },
          );
          await tx.execute(
            `INSERT INTO sale_line
               (id, sale_id, line_number, variant_id, description, quantity, unit_price, subtotal, tax_total, total)
             VALUES (?, ?, 1, ?, 'prueba', '1', '1.00', '1.00', '0.00', '1.00')`,
            [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()],
          );
        });
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      return 'no falló';
    },
    syncNow: async () => {
      await (await runtime.runner)?.runNow();
    },
  };
  (window as Window & { [E2E_HOOKS_KEY]?: E2eHooks })[E2E_HOOKS_KEY] = hooks;
}
