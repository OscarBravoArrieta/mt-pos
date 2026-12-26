/**
 * Pull de datos maestros en la caja (docs/arquitectura.md §2, pasos 3 a 5).
 *
 * Pide páginas a `syncPull` desde `sync_state.last_pulled_version` y aplica
 * cada una en una sola transacción local, junto con la versión nueva: si la
 * caja se apaga a mitad, repite la página y queda igual.
 *
 * - Terminal → `terminal_config`: así se enrola una caja recién emparejada.
 * - Variantes y medios de pago → copias locales. Lo borrado queda inactivo;
 *   nunca se borra, porque hay ventas que lo referencian.
 * - Tarifas → `tax_rate`, con todas sus versiones; los impuestos de cada
 *   variante → `variant_tax` (regla 10).
 * - Rangos DIAN → `numbering_cursor`. Un rango nuevo abre su cursor; uno que
 *   ya existe solo cambia tope, vigencia y estado. El número siguiente lo
 *   consume solo la caja (regla 6).
 */
import type {
  NumberingRangeData,
  PaymentMethodData,
  ProductVariantData,
  SyncChange,
  SyncPullRequest,
  SyncPullResponse,
  TaxRateSyncData,
  TerminalData,
} from '@mt-pos/shared-contracts';
import type { LocalDatabase, LocalTransaction } from './local-database';

/** Quien consulta `syncPull` (el transporte GraphQL, o un doble). */
export interface SyncPuller {
  pull(request: SyncPullRequest): Promise<SyncPullResponse>;
}

export interface PullResult {
  readonly pages: number;
  readonly changes: number;
  readonly toVersion: string;
}

/** La base local es de otra terminal: no se mezclan datos de dos cajas. */
export class TerminalMismatchError extends Error {
  override readonly name = 'TerminalMismatchError';
}

/** Trae y aplica páginas hasta quedar al día (o hasta `maxPages`). */
export async function pullChanges(
  db: LocalDatabase,
  puller: SyncPuller,
  terminalId: string,
  maxPages = 100,
): Promise<PullResult> {
  let pages = 0;
  let changes = 0;
  let since = await lastPulledVersion(db);
  for (; pages < maxPages;) {
    const page = await puller.pull({ terminalId, sinceVersion: since });
    await db.transaction((tx) => applyPullPage(tx, terminalId, page));
    pages++;
    changes += page.changes.length;
    since = page.toVersion;
    if (!page.hasMore) break;
  }
  return { pages, changes, toVersion: since };
}

export async function lastPulledVersion(db: LocalDatabase): Promise<string> {
  const [row] = await db.transaction((tx) =>
    tx.query<{ v: number | null }>(
      'SELECT last_pulled_version AS v FROM sync_state WHERE id = 1',
      [],
    ),
  );
  return String(row?.v ?? 0);
}

/** Aplica una página y avanza la versión, en la transacción dada. */
export async function applyPullPage(
  tx: LocalTransaction,
  terminalId: string,
  page: SyncPullResponse,
): Promise<void> {
  if (!/^\d{1,19}$/.test(page.toVersion)) {
    throw new Error('syncPull devolvió una versión inválida');
  }
  for (const change of page.changes) {
    await applyChange(tx, terminalId, change);
  }
  await tx.execute(
    `INSERT INTO sync_state (id, terminal_id, last_pulled_version) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       terminal_id = excluded.terminal_id,
       last_pulled_version = excluded.last_pulled_version`,
    [terminalId, Number(page.toVersion)],
  );
}

async function applyChange(
  tx: LocalTransaction,
  terminalId: string,
  change: SyncChange,
): Promise<void> {
  switch (change.entity) {
    case 'Terminal':
      if (change.entityId === terminalId && change.data) {
        await applyTerminal(tx, terminalId, change.data);
      }
      return;
    case 'ProductVariant':
      return change.data
        ? applyVariant(tx, change.entityId, change.data)
        : deactivate(tx, 'catalog_variant', 'id', change.entityId);
    case 'PaymentMethod':
      return change.data
        ? applyPaymentMethod(tx, change.entityId, change.data)
        : deactivate(tx, 'payment_method', 'id', change.entityId);
    case 'TaxRate':
      return change.data
        ? applyTaxRate(tx, change.entityId, change.data)
        : deactivate(tx, 'tax_rate', 'id', change.entityId);
    case 'NumberingRange':
      return change.data
        ? applyRange(tx, change.entityId, change.data)
        : deactivate(
            tx,
            'numbering_cursor',
            'numbering_range_id',
            change.entityId,
          );
    default:
      // Entidad de una versión más nueva del protocolo: se ignora.
      return;
  }
}

async function applyTerminal(
  tx: LocalTransaction,
  terminalId: string,
  data: TerminalData,
): Promise<void> {
  const [current] = await tx.query<{ terminal_id: string }>(
    'SELECT terminal_id FROM terminal_config WHERE id = 1',
    [],
  );
  if (current && current.terminal_id !== terminalId) {
    throw new TerminalMismatchError('La base local pertenece a otra terminal');
  }
  // Sin bodega, la venta se niega con un error de configuración.
  await tx.execute(
    `INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id)
       VALUES (1, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       branch_id = excluded.branch_id,
       warehouse_id = excluded.warehouse_id`,
    [terminalId, data.branchId, data.warehouseId ?? ''],
  );
}

async function applyVariant(
  tx: LocalTransaction,
  id: string,
  data: ProductVariantData,
): Promise<void> {
  await freeUnique(tx, 'catalog_variant', 'sku', data.sku, id);
  await tx.execute(
    `INSERT INTO catalog_variant (id, sku, name, price, price_includes_tax, active)
       VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       sku = excluded.sku,
       name = excluded.name,
       price = excluded.price,
       price_includes_tax = excluded.price_includes_tax,
       active = excluded.active`,
    [
      id,
      data.sku,
      data.name,
      data.price,
      data.priceIncludesTax ? 1 : 0,
      data.active ? 1 : 0,
    ],
  );
  // Un servidor anterior no envía impuestos: se dejan como están.
  if (data.taxes) {
    await tx.execute('DELETE FROM variant_tax WHERE variant_id = ?', [id]);
    for (const t of data.taxes) {
      await tx.execute(
        'INSERT INTO variant_tax (variant_id, tax_id, rate_id) VALUES (?, ?, ?)',
        [id, t.taxId, t.rateId],
      );
    }
  }
}

async function applyTaxRate(
  tx: LocalTransaction,
  id: string,
  data: TaxRateSyncData,
): Promise<void> {
  await tx.execute(
    `INSERT INTO tax_rate (id, tax_id, tax_code, kind, dian_tax_code, name, calculation,
       rate, amount_per_unit, unit_basis, series_code, valid_from, valid_to, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       tax_id = excluded.tax_id,
       tax_code = excluded.tax_code,
       kind = excluded.kind,
       dian_tax_code = excluded.dian_tax_code,
       name = excluded.name,
       calculation = excluded.calculation,
       rate = excluded.rate,
       amount_per_unit = excluded.amount_per_unit,
       unit_basis = excluded.unit_basis,
       series_code = excluded.series_code,
       valid_from = excluded.valid_from,
       valid_to = excluded.valid_to,
       active = excluded.active`,
    [
      id,
      data.taxId,
      data.taxCode,
      data.kind,
      data.dianTaxCode,
      data.name,
      data.calculation,
      data.rate,
      data.amountPerUnit,
      data.unitBasis,
      data.seriesCode,
      data.validFrom,
      data.validTo,
      data.active ? 1 : 0,
    ],
  );
}

async function applyPaymentMethod(
  tx: LocalTransaction,
  id: string,
  data: PaymentMethodData,
): Promise<void> {
  await freeUnique(tx, 'payment_method', 'code', data.code, id);
  await tx.execute(
    `INSERT INTO payment_method (id, code, name, type, allows_change, active)
       VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       code = excluded.code,
       name = excluded.name,
       type = excluded.type,
       allows_change = excluded.allows_change,
       active = excluded.active`,
    [
      id,
      data.code,
      data.name,
      data.type,
      data.allowsChange ? 1 : 0,
      data.active ? 1 : 0,
    ],
  );
}

async function applyRange(
  tx: LocalTransaction,
  id: string,
  data: NumberingRangeData,
): Promise<void> {
  // Regla 6: next_number solo se fija al abrir el cursor; después lo mueve
  // únicamente la venta en esta caja. Tampoco cambian tipo ni prefijo.
  await tx.execute(
    `INSERT INTO numbering_cursor
       (numbering_range_id, document_type, prefix, range_to, next_number, valid_from, valid_to, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (numbering_range_id) DO UPDATE SET
       range_to = excluded.range_to,
       valid_from = excluded.valid_from,
       valid_to = excluded.valid_to,
       active = excluded.active`,
    [
      id,
      data.documentType,
      data.prefix,
      data.rangeTo,
      Math.max(data.nextNumber, data.rangeFrom),
      data.validFrom,
      data.validTo,
      data.active ? 1 : 0,
    ],
  );
}

type Table =
  'catalog_variant' | 'payment_method' | 'numbering_cursor' | 'tax_rate';

function deactivate(
  tx: LocalTransaction,
  table: Table,
  key: 'id' | 'numbering_range_id',
  id: string,
): Promise<void> {
  return tx.execute(`UPDATE ${table} SET active = 0 WHERE ${key} = ?`, [id]);
}

/**
 * Un SKU o código puede pasar de una fila a otra en el servidor. Si otra fila
 * local todavía lo tiene, se le cambia por uno provisional y se desactiva; su
 * propio cambio llega en esta página o en una siguiente.
 */
async function freeUnique(
  tx: LocalTransaction,
  table: 'catalog_variant' | 'payment_method',
  column: 'sku' | 'code',
  value: string,
  id: string,
): Promise<void> {
  await tx.execute(
    `UPDATE ${table} SET ${column} = '~' || id, active = 0
      WHERE ${column} = ? AND id <> ?`,
    [value, id],
  );
}
