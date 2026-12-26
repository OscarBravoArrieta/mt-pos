/**
 * Consulta `syncPull` (docs/arquitectura.md §2, pasos 3 a 5): la caja pide los
 * cambios de datos maestros desde la última versión que aplicó.
 *
 * - Las versiones salen de `ChangeLog.version` (BIGINT): viajan como texto.
 * - Cada cambio trae la fila **vigente** al momento de leer, no la histórica.
 *   Aplicar los cambios en orden de versión deja la caja igual al servidor.
 * - Con `sinceVersion = "0"` llega todo: es la carga inicial de una caja.
 * - Solo llega lo de la caja: lo global, su sucursal, su terminal y sus rangos.
 */
export interface SyncPullRequest {
  readonly terminalId: string;
  /** Última versión aplicada en la caja (`sync_state.last_pulled_version`). */
  readonly sinceVersion: string;
  /** Máximo de filas de bitácora por página (por defecto 500). */
  readonly limit?: number;
}

export interface SyncPullResponse {
  /** ISO 8601: hora del servidor al responder. */
  readonly serverTime: string;
  /** Versión hasta la que la caja queda al día al aplicar esta página. */
  readonly toVersion: string;
  /** `true` si quedan cambios: la caja pide otra página desde `toVersion`. */
  readonly hasMore: boolean;
  readonly changes: readonly SyncChange[];
}

/** Terminal de la caja: sucursal y bodega de la que descuenta. */
export interface TerminalData {
  readonly branchId: string;
  readonly warehouseId: string | null;
  readonly active: boolean;
}

/**
 * Impuesto asignado al producto de la variante (`ProductTax`). `rateId` es la
 * tarifa asignada; si tiene serie, la caja aplica la versión vigente en la
 * fecha de la venta (`resolveAssignedRate` de libs/shared/tax).
 */
export interface VariantTaxData {
  readonly taxId: string;
  readonly rateId: string;
}

/** Lo vendible. `active` ya combina variante, producto y borrado lógico. */
export interface ProductVariantData {
  readonly sku: string;
  readonly name: string;
  /** Decimal(18,2) como texto. */
  readonly price: string;
  readonly priceIncludesTax: boolean;
  readonly active: boolean;
  /**
   * Impuestos del producto; vacío = excluido. Opcional solo porque un
   * servidor anterior no lo envía: la caja lo trata como «sin cambios».
   */
  readonly taxes?: readonly VariantTaxData[];
}

/**
 * Tarifa de un impuesto (`TaxRate` con los datos de su `Tax`), con todas sus
 * versiones en el tiempo: la caja elige la vigente al vender (regla 10).
 * Decimales como texto; vigencias como instantes ISO 8601 (medianoche en
 * hora de Colombia).
 */
export interface TaxRateSyncData {
  readonly taxId: string;
  /** IVA, INC, INC_BOLSA... */
  readonly taxCode: string;
  /** VAT, CONSUMPTION, HEALTHY, WITHHOLDING, OTHER. */
  readonly kind: string;
  readonly dianTaxCode: string;
  readonly name: string;
  /** PERCENT o PER_UNIT. */
  readonly calculation: string;
  readonly rate: string | null;
  readonly amountPerUnit: string | null;
  readonly unitBasis: string | null;
  readonly seriesCode: string | null;
  readonly validFrom: string;
  readonly validTo: string | null;
  /** `false` si la tarifa o su impuesto tienen borrado lógico. */
  readonly active: boolean;
}

export interface PaymentMethodData {
  readonly code: string;
  readonly name: string;
  /** CASH, CARD, TRANSFER, WALLET... */
  readonly type: string;
  readonly allowsChange: boolean;
  readonly active: boolean;
}

/**
 * Rango DIAN de la terminal. `nextNumber` solo sirve para abrir el cursor de
 * un rango nuevo: el número siguiente lo consume la caja (regla 6).
 * Las fechas son AAAA-MM-DD en hora de Colombia.
 */
export interface NumberingRangeData {
  readonly documentType: string;
  readonly prefix: string;
  readonly rangeFrom: number;
  readonly rangeTo: number;
  readonly nextNumber: number;
  readonly validFrom: string;
  readonly validTo: string;
  readonly active: boolean;
}

interface ChangeOf<E extends string, D> {
  readonly version: string;
  readonly entity: E;
  readonly entityId: string;
  /** `null` si la fila ya no existe en el servidor: la caja la desactiva. */
  readonly data: D | null;
}

export type SyncChange =
  | ChangeOf<'Terminal', TerminalData>
  | ChangeOf<'ProductVariant', ProductVariantData>
  | ChangeOf<'PaymentMethod', PaymentMethodData>
  | ChangeOf<'NumberingRange', NumberingRangeData>
  | ChangeOf<'TaxRate', TaxRateSyncData>;

export type SyncEntity = SyncChange['entity'];

export const SYNC_PULL_DEFAULT_LIMIT = 500;
export const SYNC_PULL_MAX_LIMIT = 1000;
