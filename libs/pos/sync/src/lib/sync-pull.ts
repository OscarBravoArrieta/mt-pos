/**
 * Pull de datos maestros en la caja (docs/arquitectura.md §2, pasos 3 a 5).
 *
 * Pide páginas a `syncPull` desde `sync_state.last_pulled_version` y aplica
 * cada una en una sola transacción local, junto con la versión nueva: si la
 * caja se apaga a mitad, repite la página y queda igual.
 *
 * - Terminal → `terminal_config`: así se enrola una caja recién emparejada.
 *   Enrolada todavía no vende: le pueden faltar productos o su rango DIAN,
 *   que llegan en páginas posteriores. Vende cuando termina su primera
 *   descarga completa (`sync_state.initial_pull_at`, ver `applyPullPage`).
 * - Variantes y medios de pago → copias locales. Lo borrado queda inactivo;
 *   nunca se borra, porque hay ventas que lo referencian.
 * - Tarifas → `tax_rate`, con todas sus versiones; los impuestos de cada
 *   variante → `variant_tax` (regla 10).
 * - Códigos de barras → `barcode` (lo borrado queda inactivo). Formatos de la
 *   etiqueta de báscula de la sucursal → `scale_label_format`: es
 *   configuración, no la referencia ninguna venta, así que un formato borrado
 *   se quita. Si la terminal cambia de sucursal, se quitan todos y el pull
 *   vuelve a empezar desde 0 para traer los de la sucursal nueva.
 * - Usuarios → `pos_user` (con el hash del PIN) y sus roles de la sucursal →
 *   `pos_user_role`; roles con sus reglas de CASL → `pos_role`. Lo borrado
 *   queda inactivo: hay ventas que referencian al cajero. Si la terminal
 *   cambia de sucursal, se quitan todos los roles hasta que la recarga
 *   traiga los de la nueva.
 * - Rangos DIAN → `numbering_cursor`. Un rango nuevo abre su cursor; uno que
 *   ya existe solo cambia tope, vigencia y estado. El número siguiente lo
 *   consume solo la caja (regla 6).
 */
import type {
  BarcodeData,
  NumberingRangeData,
  PaymentMethodData,
  PosUserData,
  ProductVariantData,
  RoleData,
  ScaleLabelFormatData,
  SyncChange,
  SyncPullRequest,
  SyncPullResponse,
  TaxRateSyncData,
  TerminalData,
} from '@mt-pos/shared-contracts';
import {
  BACKGROUND_TRANSACTION,
  type LocalDatabase,
  type LocalTransaction,
} from './local-database';
import { applyStaleClearance, recordServerProgress } from './stale-base';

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

/**
 * Trae y aplica páginas hasta quedar al día (o hasta `maxPages`). Cada página
 * se aplica en una transacción, con el tiempo máximo del adaptador: `pageSize`
 * la acota donde cada sentencia es lenta (Android, ver `SyncRunnerOptions`).
 * Sin él, el servidor usa su tamaño por defecto.
 */
export async function pullChanges(
  db: LocalDatabase,
  puller: SyncPuller,
  terminalId: string,
  maxPages = 100,
  pageSize?: number,
): Promise<PullResult> {
  let pages = 0;
  let changes = 0;
  let since = await lastPulledVersion(db);
  for (; pages < maxPages;) {
    const page = await puller.pull({
      terminalId,
      sinceVersion: since,
      ...(pageSize === undefined ? {} : { limit: pageSize }),
    });
    const saved = await db.transaction(async (tx) => {
      const version = await applyPullPage(tx, terminalId, page);
      // ¿La base local va atrás de lo que el servidor ya recibió? (regla 6)
      await recordServerProgress(tx, page.lastReceivedSeq, page.serverTime);
      // ¿Soporte la desbloqueó? Después de medir: ve la detección de esta página.
      await applyStaleClearance(tx, page.lastReceivedSeq, page.staleClearedAt);
      return version;
    }, BACKGROUND_TRANSACTION);
    pages++;
    changes += page.changes.length;
    // La terminal cambió de sucursal: se vuelve a pedir desde 0.
    const restarted = saved !== page.toVersion;
    since = saved;
    if (!page.hasMore && !restarted) break;
  }
  return { pages, changes, toVersion: since };
}

export async function lastPulledVersion(db: LocalDatabase): Promise<string> {
  const [row] = await db.transaction(
    (tx) =>
      tx.query<{ v: number | null }>(
        'SELECT last_pulled_version AS v FROM sync_state WHERE id = 1',
        [],
      ),
    BACKGROUND_TRANSACTION,
  );
  return String(row?.v ?? 0);
}

/**
 * Aplica una página y avanza la versión, en la transacción dada. Devuelve la
 * versión guardada: `toVersion`, o "0" si la terminal cambió de sucursal (lo
 * de la sucursal nueva tiene versiones que la caja ya pasó).
 *
 * La última página (sin `hasMore`) de una caja ya enrolada marca su primera
 * descarga completa (`initial_pull_at`), en la misma transacción: desde ahí
 * puede vender. Se marca una sola vez; una recarga desde 0 no la quita.
 *
 * Si la terminal cambió de sucursal, marca `scale_formats_pending_since`: la
 * caja no lee etiquetas de báscula hasta que la recarga llegue a su última
 * página, que borra la marca.
 */
export async function applyPullPage(
  tx: LocalTransaction,
  terminalId: string,
  page: SyncPullResponse,
): Promise<string> {
  if (!/^\d{1,19}$/.test(page.toVersion)) {
    throw new Error('syncPull devolvió una versión inválida');
  }
  let branchChanged = false;
  for (const change of page.changes) {
    if (await applyChange(tx, terminalId, change)) branchChanged = true;
  }
  const saved = branchChanged ? '0' : page.toVersion;
  await tx.execute(
    `INSERT INTO sync_state (id, terminal_id, last_pulled_version) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       terminal_id = excluded.terminal_id,
       last_pulled_version = excluded.last_pulled_version`,
    [terminalId, Number(saved)],
  );
  if (branchChanged) {
    // Sin los formatos de la sucursal nueva no se leen etiquetas de báscula
    // hasta que termine la recarga (migración local 11).
    await tx.execute(
      'UPDATE sync_state SET scale_formats_pending_since = ? WHERE id = 1',
      [page.serverTime],
    );
  } else if (!page.hasMore) {
    await tx.execute(
      `UPDATE sync_state SET initial_pull_at = COALESCE(initial_pull_at, ?)
        WHERE id = 1 AND EXISTS (SELECT 1 FROM terminal_config WHERE id = 1)`,
      [page.serverTime],
    );
    await tx.execute(
      'UPDATE sync_state SET scale_formats_pending_since = NULL WHERE id = 1',
      [],
    );
  }
  return saved;
}

/** Devuelve `true` si la terminal cambió de sucursal. */
async function applyChange(
  tx: LocalTransaction,
  terminalId: string,
  change: SyncChange,
): Promise<boolean> {
  if (change.entity === 'Terminal') {
    return change.entityId === terminalId && change.data
      ? applyTerminal(tx, terminalId, change.data)
      : false;
  }
  await applyMasterData(tx, change);
  return false;
}

async function applyMasterData(
  tx: LocalTransaction,
  change: Exclude<SyncChange, { entity: 'Terminal' }>,
): Promise<void> {
  switch (change.entity) {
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
    case 'Barcode':
      return change.data
        ? applyBarcode(tx, change.entityId, change.data)
        : deactivate(tx, 'barcode', 'id', change.entityId);
    case 'ScaleLabelFormat':
      return change.data
        ? applyScaleLabelFormat(tx, change.entityId, change.data)
        : tx.execute('DELETE FROM scale_label_format WHERE id = ?', [
            change.entityId,
          ]);
    case 'User':
      return change.data
        ? applyUser(tx, change.entityId, change.data)
        : deactivate(tx, 'pos_user', 'id', change.entityId);
    case 'Role':
      return change.data
        ? applyRole(tx, change.entityId, change.data)
        : deactivate(tx, 'pos_role', 'id', change.entityId);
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
): Promise<boolean> {
  const [current] = await tx.query<{ terminal_id: string; branch_id: string }>(
    'SELECT terminal_id, branch_id FROM terminal_config WHERE id = 1',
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
  if (!current || current.branch_id === data.branchId) return false;
  // Otra sucursal: sus formatos de báscula no son los de esta caja.
  await tx.execute('DELETE FROM scale_label_format', []);
  // Ni los roles de cada usuario, que son por sucursal (revisión del PR #27):
  // nadie vende con los permisos de la sucursal anterior. Hasta que la
  // recarga desde 0 traiga los de la nueva, nadie entra ni vende.
  await tx.execute('DELETE FROM pos_user_role', []);
  return true;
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

async function applyBarcode(
  tx: LocalTransaction,
  id: string,
  data: BarcodeData,
): Promise<void> {
  await freeUnique(tx, 'barcode', 'code', data.code, id);
  // El PLU se guarda como número: la etiqueta trae "01234" y el código "1234".
  const plu =
    data.kind === 'SCALE_PLU' && /^\d{1,9}$/.test(data.code)
      ? Number(data.code)
      : null;
  await tx.execute(
    `INSERT INTO barcode (id, variant_id, code, kind, pack_quantity, plu, active)
       VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       variant_id = excluded.variant_id,
       code = excluded.code,
       kind = excluded.kind,
       pack_quantity = excluded.pack_quantity,
       plu = excluded.plu,
       active = excluded.active`,
    [
      id,
      data.variantId,
      data.code,
      data.kind,
      data.packQuantity,
      plu,
      data.active ? 1 : 0,
    ],
  );
}

async function applyScaleLabelFormat(
  tx: LocalTransaction,
  id: string,
  data: ScaleLabelFormatData,
): Promise<void> {
  await tx.execute(
    `INSERT INTO scale_label_format (id, prefix, plu_length, value_length, value_kind, active)
       VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       prefix = excluded.prefix,
       plu_length = excluded.plu_length,
       value_length = excluded.value_length,
       value_kind = excluded.value_kind,
       active = excluded.active`,
    [
      id,
      data.prefix,
      data.pluLength,
      data.valueLength,
      data.valueKind,
      data.active ? 1 : 0,
    ],
  );
}

async function applyUser(
  tx: LocalTransaction,
  id: string,
  data: PosUserData,
): Promise<void> {
  await tx.execute(
    `INSERT INTO pos_user (id, name, pin_hash, active) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       name = excluded.name,
       pin_hash = excluded.pin_hash,
       active = excluded.active`,
    [id, data.name, data.pinHash, data.active ? 1 : 0],
  );
  await tx.execute('DELETE FROM pos_user_role WHERE user_id = ?', [id]);
  for (const roleId of new Set(data.roleIds)) {
    await tx.execute(
      'INSERT INTO pos_user_role (user_id, role_id) VALUES (?, ?)',
      [id, roleId],
    );
  }
}

async function applyRole(
  tx: LocalTransaction,
  id: string,
  data: RoleData,
): Promise<void> {
  await tx.execute(
    `INSERT INTO pos_role (id, name, rules, active) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       name = excluded.name,
       rules = excluded.rules,
       active = excluded.active`,
    [id, data.name, JSON.stringify(data.rules ?? []), data.active ? 1 : 0],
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
  | 'catalog_variant'
  | 'payment_method'
  | 'numbering_cursor'
  | 'tax_rate'
  | 'barcode'
  | 'pos_user'
  | 'pos_role';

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
  table: 'catalog_variant' | 'payment_method' | 'barcode',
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
