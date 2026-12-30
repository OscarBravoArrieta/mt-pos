// Solo para pruebas de pos-sync (Node): adaptador de referencia de
// LocalDatabase sobre node:sqlite con el esquema de local-sync.sql. Fuera del
// build de la librería (tsconfig.lib excluye src/testing). El adaptador de
// producción está en libs/pos/local-db; no se usa aquí para no crear una
// dependencia circular (local-db depende de pos-sync).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  TRANSACTION_CONTROL,
  type LocalDatabase,
  type LocalTransaction,
  type SqlRow,
  type SqlValue,
} from '../lib/local-database';

// Las migraciones locales reales, en orden (ver LOCAL_MIGRATION_FILES de
// libs/pos/local-db). Aquí se leen directo para no depender de esa librería.
const MIGRATIONS = [
  'local-sync.sql',
  '002-pos-sales.sql',
  '003-pos-sync-hardening.sql',
  '004-pos-sync-pull.sql',
  '005-pos-taxes.sql',
  '006-pos-barcodes.sql',
  '007-pos-users.sql',
  '008-pos-stale-base.sql',
  '009-pos-initial-pull.sql',
  '010-pos-sale-tax-unit.sql',
  '011-pos-scale-formats-pending.sql',
  '012-pos-pending-charge.sql',
  '013-pos-stale-last-detection.sql',
  '014-pos-print-queue.sql',
  '015-pos-printers.sql',
  '016-pos-print-job-label.sql',
  '017-pos-drawer-openings.sql',
  '018-pos-cash-shifts.sql',
  '019-pos-cash-movements.sql',
  '020-pos-sale-receipt.sql',
];
const SCHEMA = MIGRATIONS.map((file) =>
  readFileSync(
    join(import.meta.dirname, '../../../local-db/migrations', file),
    'utf8',
  ),
).join('\n');

/**
 * Adaptador de referencia de `LocalDatabase` sobre `node:sqlite`. Cumple el
 * contrato de local-database.ts: tx nuevo por transacción y cerrado al
 * terminar, transacciones en serie y control de transacción solo del adaptador.
 */
export function openTestDatabase(): { db: LocalDatabase; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(SCHEMA);
  raw.exec('CREATE TABLE sale_probe (id TEXT PRIMARY KEY)');
  let queue: Promise<unknown> = Promise.resolve();

  const db: LocalDatabase = {
    transaction(work) {
      const run = async () => {
        let open = true;
        const guard = (sql: string) => {
          if (!open) {
            throw new Error(
              'LocalTransaction cerrada: se usó después del commit o del rollback',
            );
          }
          if (TRANSACTION_CONTROL.test(sql)) {
            throw new Error('El control de la transacción es del adaptador');
          }
        };
        const tx: LocalTransaction = {
          async execute(sql: string, params: readonly SqlValue[]) {
            guard(sql);
            raw.prepare(sql).run(...params);
          },
          async query<T extends SqlRow = SqlRow>(
            sql: string,
            params: readonly SqlValue[],
          ) {
            guard(sql);
            return raw.prepare(sql).all(...params) as unknown as T[];
          },
        };
        raw.exec('BEGIN');
        try {
          const result = await work(tx);
          raw.exec('COMMIT');
          return result;
        } catch (error) {
          raw.exec('ROLLBACK');
          throw error;
        } finally {
          open = false;
        }
      };
      // Cola: una transacción espera a que termine la anterior.
      const result = queue.then(run, run);
      queue = result.catch(() => undefined);
      return result;
    },
  };
  return { db, raw };
}
