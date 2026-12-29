import { Decimal } from 'decimal.js';
import {
  MAX_CLOCK_SKEW_MS,
  SALE_COMPLETED,
  type SaleCompletedPayload,
} from '@mt-pos/shared-contracts';
import { canOn } from '@mt-pos/shared-authz';
import { isUuid, isUuidV7, newId } from '@mt-pos/shared-domain';
import {
  appendToOutbox,
  type LocalDatabase,
  type LocalTransaction,
} from '@mt-pos/pos-sync';
import {
  TaxEngineError,
  calculateDocument,
  resolveAssignedRate,
  type AppliedTax,
  type LineTaxResult,
  type TaxCalculation,
  type TaxKind,
  type TaxLineInput,
  type TaxRateData,
} from '@mt-pos/shared-tax';
import { canSellInShift, openShiftIn } from './cash-shift';
import { loadAbility } from './cashier-session';

/** Decimal propio (no toca la configuración global de decimal.js). */
const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export interface SaleContext {
  readonly terminalId: string;
  /** Reloj del dispositivo, inyectado para poder probar. */
  readonly now: () => Date;
}

export interface SaleLineInput {
  readonly variantId: string;
  /** Cantidad como string decimal (hasta 4 decimales). */
  readonly quantity: string;
}

export interface CompleteSaleInput {
  /**
   * UUIDv7 de la venta, generado por quien cobra **antes** de cobrar
   * (regla 3). Un reintento con el mismo `saleId` devuelve la venta ya
   * cerrada en vez de crear otra (docs/arquitectura.md §5, «Ventas
   * idempotentes»).
   */
  readonly saleId: string;
  readonly cashierId: string;
  readonly lines: readonly SaleLineInput[];
  readonly payment: {
    readonly paymentMethodId: string;
    /** Efectivo recibido. Si se omite, se toma el total exacto. */
    readonly tendered?: string;
  };
}

export interface CompletedSale {
  readonly saleId: string;
  readonly eventId: string;
  /** Prefijo y consecutivo DIAN, p. ej. `CJ1` + `27` → `CJ127`. */
  readonly documentNumber: string;
  readonly total: string;
  readonly change: string;
  /** Se emitió sin red: el documento se transmite en contingencia. */
  readonly isContingency: boolean;
  /**
   * La venta ya existía con este `saleId` y esta llamada no escribió nada:
   * no consumió consecutivo ni escribió evento. Puede que el tiquete no se
   * haya impreso; reimprimir es decisión de la pantalla.
   */
  readonly replayed: boolean;
}

/** Venta ya cerrada en esta caja, tal como la guarda la base local. */
export type ConfirmedSale = Omit<CompletedSale, 'replayed'>;

export type SaleErrorCode =
  | 'NOT_ENROLLED'
  | 'INITIAL_PULL_PENDING'
  | 'CASHIER_NOT_ALLOWED'
  /** La caja maneja turnos y no hay uno abierto. */
  | 'SHIFT_REQUIRED'
  /** El turno abierto es de otro cajero. */
  | 'SHIFT_OF_ANOTHER_CASHIER'
  | 'EMPTY_SALE'
  | 'CLOCK_SKEW'
  | 'CLOCK_NOT_VERIFIED'
  | 'STALE_LOCAL_DATA'
  | 'INVALID_INPUT'
  | 'SALE_ID_CONFLICT'
  | 'UNKNOWN_VARIANT'
  | 'UNKNOWN_PAYMENT_METHOD'
  | 'INSUFFICIENT_PAYMENT'
  | 'NO_NUMBERING_RANGE'
  | 'TAX_NOT_CONFIGURED'
  | 'TAX_EXCEEDS_PRICE';

/**
 * La venta no se pudo cerrar. `code` es para la interfaz, que muestra el
 * mensaje por i18n; la transacción ya hizo rollback y no queda nada escrito.
 */
export class SaleError extends Error {
  override readonly name = 'SaleError';
  constructor(
    readonly code: SaleErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const POS_EQUIVALENT = 'POS_EQUIVALENT';
const COLOMBIA_OFFSET_MS = 5 * 60 * 60 * 1000;
/** Tolerancia para detectar que el reloj del equipo retrocedió. */
const CLOCK_BACKWARDS_TOLERANCE_MS = 60_000;
const DECIMAL = /^\d+(\.\d{1,2})?$/;

/** Fecha local de Colombia (AAAA-MM-DD), para la vigencia de los rangos DIAN. */
function colombiaDate(at: Date): string {
  return new Date(at.getTime() - COLOMBIA_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Cierra una venta en la caja, **sin red** (regla 1). En una sola transacción
 * (regla 4):
 *
 * 0. Exige un cajero activo de la caja con permiso de vender como él mismo
 *    (sus roles llegaron por syncPull; regla 1: sin red) y, si la caja maneja
 *    turnos, uno abierto en el que pueda vender (docs/specs/turnos.md).
 * 1. Bloquea si el reloj no se ha medido nunca contra el servidor, si se
 *    desfasó más de 5 minutos en la última medición, o si retrocedió frente a
 *    la última venta o sincronización (la hora es parte del CUDE).
 * 2. Calcula impuestos con libs/shared/tax.
 * 3. Toma el consecutivo DIAN de `numbering_cursor`: por tipo de documento y
 *    fecha local, nunca por un rango fijo (regla 6).
 * 4. Guarda la venta local y escribe `SaleCompleted` en el outbox.
 *
 * Si algo falla, nada queda escrito y el consecutivo no se consume.
 *
 * Es idempotente por `input.saleId`: si esa venta ya existe y el pedido es el
 * mismo, la devuelve con `replayed: true` sin escribir nada; si el pedido es
 * otro, falla con `SALE_ID_CONFLICT`. Así, un reintento tras perder la
 * respuesta (WebView recargado, app reiniciada) nunca cobra dos veces.
 */
export async function completeSale(
  db: LocalDatabase,
  ctx: SaleContext,
  input: CompleteSaleInput,
): Promise<CompletedSale> {
  if (input.lines.length === 0) {
    throw new SaleError('EMPTY_SALE', 'La venta no tiene productos');
  }
  // Regla 3: el id de la venta nace en la caja, como UUIDv7.
  if (!isUuidV7(input.saleId)) {
    throw new SaleError('INVALID_INPUT', 'Identificador de venta inválido');
  }
  // Datos que el servidor exige; se validan antes de consumir el consecutivo.
  if (!isUuid(input.cashierId)) {
    throw new SaleError('INVALID_INPUT', 'Cajero inválido');
  }
  if (input.payment.tendered != null && !DECIMAL.test(input.payment.tendered)) {
    throw new SaleError('INVALID_INPUT', 'Valor recibido inválido');
  }
  return db.transaction(async (tx) => {
    // Primero, antes de los chequeos de reloj, base y permisos: una venta que
    // ya existe es un hecho y se informa aunque esos chequeos hoy fallen.
    const existing = await loadSale(tx, input.saleId);
    if (existing) {
      if (!sameRequest(existing, input)) {
        throw new SaleError(
          'SALE_ID_CONFLICT',
          'Ya existe otra venta con este identificador',
        );
      }
      return { ...existing.sale, replayed: true };
    }

    const now = ctx.now();

    const [config] = await tx.query<{
      terminal_id: string;
      branch_id: string;
      warehouse_id: string;
    }>(
      'SELECT terminal_id, branch_id, warehouse_id FROM terminal_config WHERE id = 1',
      [],
    );
    if (
      !config ||
      config.terminal_id !== ctx.terminalId ||
      !isUuid(config.branch_id) ||
      !isUuid(config.warehouse_id)
    ) {
      throw new SaleError('NOT_ENROLLED', 'La caja no está enrolada');
    }

    // Permisos del cajero (docs/arquitectura.md, «Usuarios con PIN en la caja»):
    // el PIN lo verificó la entrada (`signIn`); aquí se comprueba que siga
    // activo y pueda vender. Solo se exige cuando la caja ya recibió usuarios
    // por pull: una caja recién actualizada sin red, o de un cliente cuya base
    // aún no tiene la migración de usuarios, sigue vendiendo como antes. Los
    // usuarios desactivados se quedan en pos_user, así que la exigencia no se
    // pierde después.
    const [known] = await tx.query<{ n: number }>(
      'SELECT EXISTS (SELECT 1 FROM pos_user) AS n',
      [],
    );
    const shift = await openShiftIn(tx);
    if (known?.n) {
      const cashier = await loadAbility(tx, input.cashierId);
      if (!canOn(cashier, 'create', 'Sale', { cashierId: input.cashierId })) {
        throw new SaleError(
          'CASHIER_NOT_ALLOWED',
          'El cajero no puede vender en esta caja',
        );
      }
      if (shift && !canSellInShift(cashier, shift)) {
        throw new SaleError(
          'SHIFT_OF_ANOTHER_CASHIER',
          'El turno abierto es de otro cajero',
        );
      }
    }

    const [sync] = await tx.query<{
      clock_skew_ms: number | null;
      online: number;
      last_sync_at: string | null;
      stale_since: string | null;
      initial_pull_at: string | null;
      cash_shifts_since: string | null;
    }>(
      'SELECT clock_skew_ms, online, last_sync_at, stale_since, initial_pull_at, cash_shifts_since FROM sync_state WHERE id = 1',
      [],
    );
    if (!sync?.initial_pull_at) {
      // Enrolada pero sin su primera descarga completa (se cortó la red a
      // mitad): le pueden faltar productos, medios de pago o su rango DIAN.
      // Solo pasa antes de la primera descarga; después vende sin red.
      throw new SaleError(
        'INITIAL_PULL_PENDING',
        'La caja aún no termina de descargar sus datos del servidor',
      );
    }
    if (sync?.stale_since) {
      // Base restaurada o clonada: el servidor ya recibió de esta terminal
      // ventas que esta base no tiene. Vender repetiría consecutivos DIAN
      // ya impresos (regla 6). Soporte la enrola como terminal nueva.
      throw new SaleError(
        'STALE_LOCAL_DATA',
        'La base de la caja es una copia vieja: no puede vender',
      );
    }
    if (sync?.clock_skew_ms == null) {
      // El enrolamiento exige red: una caja sin ninguna medición no vende.
      throw new SaleError(
        'CLOCK_NOT_VERIFIED',
        'La hora del equipo aún no se ha verificado con el servidor',
      );
    }
    if (Math.abs(sync.clock_skew_ms) > MAX_CLOCK_SKEW_MS) {
      throw new SaleError(
        'CLOCK_SKEW',
        'La hora del equipo difiere más de 5 minutos de la del servidor',
      );
    }
    // Sin red no hay medición nueva: se detecta si el reloj retrocedió
    // (p. ej. batería del BIOS agotada) frente a lo último que se registró.
    const [last] = await tx.query<{ last_sale: string | null }>(
      'SELECT MAX(occurred_at) AS last_sale FROM sale',
      [],
    );
    const latestKnown = Math.max(
      Date.parse(last?.last_sale ?? '') || 0,
      Date.parse(sync.last_sync_at ?? '') || 0,
    );
    if (now.getTime() < latestKnown - CLOCK_BACKWARDS_TOLERANCE_MS) {
      throw new SaleError(
        'CLOCK_SKEW',
        'La hora del equipo es anterior a la última venta o sincronización',
      );
    }
    // Sin usuarios nadie podría abrir un turno: esa caja sigue como antes.
    if (known?.n && sync.cash_shifts_since && !shift) {
      throw new SaleError('SHIFT_REQUIRED', 'Hay que abrir el turno de caja');
    }
    // Regla de contingencia provisional: sin red según el último contacto con
    // el servidor (latido del worker). La regla fiscal definitiva está
    // pendiente del asesor tributario (docs/arquitectura.md §4).
    const isContingency = sync.online === 0;

    // Catálogo local.
    const ids = [...new Set(input.lines.map((l) => l.variantId))];
    const variants = await tx.query<{
      id: string;
      name: string;
      price: string;
      price_includes_tax: number;
    }>(
      `SELECT id, name, price, price_includes_tax FROM catalog_variant
        WHERE active = 1 AND id IN (${ids.map(() => '?').join(', ')})`,
      ids,
    );
    const byId = new Map(
      variants.filter((v) => v.name.trim() !== '').map((v) => [v.id, v]),
    );
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw new SaleError(
        'UNKNOWN_VARIANT',
        `Producto desconocido: ${missing.join(', ')}`,
      );
    }

    // Impuestos (regla 10): los que el servidor asignó a cada producto, en
    // la versión de su tarifa vigente a la hora de la venta. Sin impuestos
    // asignados, el producto es excluido. Si falta una tarifa asignada, la
    // venta no se cierra: nunca se cobra sin el impuesto que corresponde.
    const { taxesOf, dianTaxCodeOf, unitBasisOf } = await loadTaxes(
      tx,
      ids,
      now,
    );
    const taxInputs: TaxLineInput[] = input.lines.map((l) => {
      const v = byId.get(l.variantId) as {
        price: string;
        price_includes_tax: number;
      };
      return {
        quantity: l.quantity,
        unitPrice: v.price,
        priceIncludesTax: v.price_includes_tax === 1,
        taxes: taxesOf(l.variantId),
      };
    });
    let doc: ReturnType<typeof calculateDocument>;
    try {
      doc = calculateDocument(taxInputs);
    } catch (error) {
      if (error instanceof TaxEngineError) {
        throw saleErrorFromTaxEngine(error);
      }
      throw error;
    }

    const [method] = await tx.query<{ id: string; allows_change: number }>(
      'SELECT id, allows_change FROM payment_method WHERE id = ? AND active = 1',
      [input.payment.paymentMethodId],
    );
    if (!method) {
      throw new SaleError(
        'UNKNOWN_PAYMENT_METHOD',
        'Medio de pago desconocido',
      );
    }
    const total = new Money(doc.total);
    const tendered = new Money(input.payment.tendered ?? doc.total);
    if (tendered.lt(total)) {
      throw new SaleError('INSUFFICIENT_PAYMENT', 'El pago no cubre el total');
    }
    if (tendered.gt(total) && method.allows_change !== 1) {
      throw new SaleError(
        'INSUFFICIENT_PAYMENT',
        'Este medio de pago no admite cambio',
      );
    }
    const change = tendered.minus(total).toFixed(2);

    // Regla 6: consecutivo de esta terminal, en esta misma transacción.
    const [numbering] = await tx.query<{
      number: number;
      prefix: string;
      numbering_range_id: string;
    }>(
      `UPDATE numbering_cursor SET next_number = next_number + 1
        WHERE numbering_range_id = (
          SELECT numbering_range_id FROM numbering_cursor
           WHERE document_type = ? AND active = 1 AND next_number <= range_to
             AND (valid_from IS NULL OR valid_from <= ?) AND valid_to >= ?
           ORDER BY valid_to, numbering_range_id LIMIT 1)
        RETURNING next_number - 1 AS number, prefix, numbering_range_id`,
      [POS_EQUIVALENT, colombiaDate(now), colombiaDate(now)],
    );
    if (numbering && !isUuid(numbering.numbering_range_id)) {
      // Rollback: el consecutivo tomado se deshace con la transacción.
      throw new SaleError('NO_NUMBERING_RANGE', 'Rango de numeración inválido');
    }
    if (!numbering) {
      throw new SaleError(
        'NO_NUMBERING_RANGE',
        'No hay rango de numeración vigente',
      );
    }

    const saleId = input.saleId;
    const lines = input.lines.map((l, i) => {
      const v = byId.get(l.variantId) as { name: string; price: string };
      const r = doc.lines[i];
      return {
        id: newId(),
        lineNumber: i + 1,
        variantId: l.variantId,
        description: v.name,
        quantity: l.quantity,
        unitPrice: v.price,
        discountAmount: r.discount,
        subtotal: r.base,
        taxTotal: r.taxTotal,
        total: r.total,
        taxes: r.taxes.map((t) => ({
          id: newId(),
          taxId: t.taxId,
          rate: t.rate,
          amountPerUnit: t.amountPerUnit,
          base: t.base,
          taxableUnits: t.taxableUnits,
          amount: t.amount,
          kind: t.kind,
          dianTaxCode: dianTaxCodeOf(t.rateId),
          // Versión de la tarifa aplicada y cómo se calculó (regla 10).
          rateId: t.rateId,
          calculation: t.calculation,
          unitBasis: unitBasisOf(t.rateId),
        })),
      };
    });
    const paymentId = newId();
    const payload: SaleCompletedPayload = {
      saleId,
      branchId: config.branch_id,
      channel: 'COUNTER',
      shiftId: shift?.id ?? null,
      cashierId: input.cashierId,
      subtotal: doc.base,
      discountTotal: doc.discount,
      taxTotal: doc.taxTotal,
      total: doc.total,
      lines,
      payments: [
        {
          id: paymentId,
          paymentMethodId: method.id,
          amount: doc.total,
          tendered: tendered.toFixed(2),
          change,
        },
      ],
      // Regla 5: el stock cambia por movimientos; sale del inventario (negativo).
      inventoryMovements: input.lines.map((l) => ({
        id: newId(),
        warehouseId: config.warehouse_id,
        variantId: l.variantId,
        quantity: new Money(l.quantity).negated().toString(),
        unitCost: '0',
        totalCost: '0',
      })),
      fiscalDocument: {
        id: newId(),
        type: POS_EQUIVALENT,
        numberingRangeId: numbering.numbering_range_id,
        prefix: numbering.prefix,
        number: numbering.number,
        issuedAt: now.toISOString(),
        // Marcador: el CUDE real llega con libs/shared/fiscal-co (prueba fiscal).
        uniqueCode: `POC-PENDIENTE-CUDE-${saleId}`,
        qrData: '',
        isContingency,
      },
    };

    // Una sola lectura del reloj para toda la venta: issuedAt, occurredAt y el
    // rango no pueden caer a lados distintos de la medianoche.
    const draft = await appendToOutbox(
      tx,
      { terminalId: ctx.terminalId, now: () => now },
      {
        eventType: SALE_COMPLETED,
        aggregateType: 'Sale',
        aggregateId: saleId,
        payload,
      },
    );

    await tx.execute(
      `INSERT INTO sale (id, cashier_id, subtotal, tax_total, total, document_type,
         document_prefix, document_number, numbering_range_id, is_contingency,
         occurred_at, outbox_event_id, shift_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        saleId,
        input.cashierId,
        doc.base,
        doc.taxTotal,
        doc.total,
        POS_EQUIVALENT,
        numbering.prefix,
        numbering.number,
        numbering.numbering_range_id,
        isContingency ? 1 : 0,
        draft.occurredAt,
        draft.eventId,
        shift?.id ?? null,
      ],
    );
    for (const line of lines) {
      await tx.execute(
        `INSERT INTO sale_line (id, sale_id, line_number, variant_id, description,
           quantity, unit_price, subtotal, tax_total, total)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          line.id,
          saleId,
          line.lineNumber,
          line.variantId,
          line.description,
          line.quantity,
          line.unitPrice,
          line.subtotal,
          line.taxTotal,
          line.total,
        ],
      );
    }
    // Copia de cada tarifa aplicada (regla 10), igual a lo que va en el evento.
    for (const [i, line] of lines.entries()) {
      const results = doc.lines[i]?.taxes ?? [];
      for (const [j, t] of line.taxes.entries()) {
        const r = results[j] as LineTaxResult;
        await tx.execute(
          `INSERT INTO sale_line_tax (id, sale_line_id, tax_id, tax_code, kind,
             dian_tax_code, rate_id, calculation, rate, amount_per_unit, base,
             taxable_units, amount, unit_basis)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            t.id,
            line.id,
            t.taxId,
            r.taxCode,
            r.kind,
            t.dianTaxCode ?? null,
            r.rateId,
            r.calculation,
            t.rate,
            t.amountPerUnit,
            t.base,
            t.taxableUnits,
            t.amount,
            t.unitBasis ?? null,
          ],
        );
      }
    }
    await tx.execute(
      `INSERT INTO sale_payment (id, sale_id, payment_method_id, amount, tendered, change)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [paymentId, saleId, method.id, doc.total, tendered.toFixed(2), change],
    );
    // La marca de `beginCharge` ya no hace falta: la venta está. Va en la
    // misma transacción: o quedan la venta sin marca, o la marca sin venta.
    await tx.execute('DELETE FROM pending_charge WHERE sale_id = ?', [saleId]);

    return {
      saleId,
      eventId: draft.eventId,
      documentNumber: `${numbering.prefix}${numbering.number}`,
      total: doc.total,
      change,
      isContingency,
      replayed: false,
    };
  });
}

/**
 * Busca una venta cerrada en esta caja por su `saleId`, sin escribir nada.
 * La pantalla de venta la consulta al arrancar si quedó un cobro en el aire:
 * si existe, el cobro se confirmó; si no, se puede reintentar con el mismo id.
 */
export async function findCompletedSale(
  db: LocalDatabase,
  saleId: string,
): Promise<ConfirmedSale | null> {
  if (!isUuid(saleId)) return null;
  const found = await db.transaction((tx) => loadSale(tx, saleId));
  return found?.sale ?? null;
}

/** Venta guardada y lo que se pidió al cerrarla, para comparar un reintento. */
interface StoredSale {
  readonly sale: ConfirmedSale;
  readonly cashierId: string;
  readonly lines: readonly { variantId: string; quantity: string }[];
  readonly payments: readonly {
    paymentMethodId: string;
    tendered: string | null;
  }[];
}

/** Uso interno de la librería (pending-sale); no se exporta en el índice. */
export async function loadSale(
  tx: LocalTransaction,
  saleId: string,
): Promise<StoredSale | null> {
  const [row] = await tx.query<{
    cashier_id: string;
    total: string;
    document_prefix: string;
    document_number: number;
    is_contingency: number;
    outbox_event_id: string;
  }>(
    `SELECT cashier_id, total, document_prefix, document_number, is_contingency,
            outbox_event_id
       FROM sale WHERE id = ?`,
    [saleId],
  );
  if (!row) return null;
  const lines = await tx.query<{ variant_id: string; quantity: string }>(
    'SELECT variant_id, quantity FROM sale_line WHERE sale_id = ? ORDER BY line_number',
    [saleId],
  );
  const payments = await tx.query<{
    payment_method_id: string;
    tendered: string | null;
    change: string | null;
  }>(
    'SELECT payment_method_id, tendered, change FROM sale_payment WHERE sale_id = ? ORDER BY id',
    [saleId],
  );
  return {
    sale: {
      saleId,
      eventId: row.outbox_event_id,
      documentNumber: `${row.document_prefix}${row.document_number}`,
      total: row.total,
      change: payments[0]?.change ?? '0.00',
      isContingency: row.is_contingency === 1,
    },
    cashierId: row.cashier_id,
    lines: lines.map((l) => ({
      variantId: l.variant_id,
      quantity: l.quantity,
    })),
    payments: payments.map((p) => ({
      paymentMethodId: p.payment_method_id,
      tendered: p.tendered,
    })),
  };
}

/**
 * ¿El reintento pide lo mismo que la venta guardada? Mismo cajero, mismas
 * líneas en el mismo orden (cantidades comparadas como decimales), mismo medio
 * de pago y mismo valor recibido (sin él, el total exacto, como al cerrarla).
 */
function sameRequest(stored: StoredSale, input: CompleteSaleInput): boolean {
  if (stored.cashierId !== input.cashierId) return false;
  if (stored.lines.length !== input.lines.length) return false;
  const sameLines = input.lines.every((l, i) => {
    const s = stored.lines[i];
    return (
      s !== undefined &&
      s.variantId === l.variantId &&
      sameDecimal(s.quantity, l.quantity)
    );
  });
  if (!sameLines) return false;
  const [payment] = stored.payments;
  return (
    stored.payments.length === 1 &&
    payment !== undefined &&
    payment.paymentMethodId === input.payment.paymentMethodId &&
    sameDecimal(
      payment.tendered ?? stored.sale.total,
      input.payment.tendered ?? stored.sale.total,
    )
  );
}

function sameDecimal(a: string, b: string): boolean {
  try {
    return new Money(a).eq(new Money(b));
  } catch {
    // Una cantidad ilegible en el reintento no es el mismo pedido.
    return false;
  }
}

type TaxRateRow = {
  id: string;
  tax_id: string;
  tax_code: string;
  kind: string;
  dian_tax_code: string | null;
  name: string;
  calculation: string;
  rate: string | null;
  amount_per_unit: string | null;
  unit_basis: string | null;
  series_code: string | null;
  valid_from: string;
  valid_to: string | null;
  active: number;
};

/**
 * Impuestos de las variantes de la venta, ya resueltos para `at`. Devuelve
 * una función por variante; lanza `TAX_NOT_CONFIGURED` si falta una tarifa
 * asignada o ninguna versión de su serie está vigente.
 */
async function loadTaxes(
  tx: LocalTransaction,
  variantIds: readonly string[],
  at: Date,
): Promise<{
  taxesOf: (variantId: string) => AppliedTax[];
  dianTaxCodeOf: (rateId: string) => string | null;
  unitBasisOf: (rateId: string) => string | null;
}> {
  const marks = variantIds.map(() => '?').join(', ');
  const assigned = await tx.query<{
    variant_id: string;
    tax_id: string;
    rate_id: string;
  }>(
    `SELECT variant_id, tax_id, rate_id FROM variant_tax
      WHERE variant_id IN (${marks}) ORDER BY variant_id, tax_id`,
    [...variantIds],
  );
  if (assigned.length === 0) {
    return {
      taxesOf: () => [],
      dianTaxCodeOf: () => null,
      unitBasisOf: () => null,
    };
  }

  const taxIds = [...new Set(assigned.map((a) => a.tax_id))];
  const rows = await tx.query<TaxRateRow>(
    `SELECT id, tax_id, tax_code, kind, dian_tax_code, name, calculation, rate,
            amount_per_unit,
            unit_basis, series_code, valid_from, valid_to, active
       FROM tax_rate WHERE tax_id IN (${taxIds.map(() => '?').join(', ')})`,
    taxIds,
  );
  const rates = rows.map(toTaxRateData);
  const byId = new Map(rates.map((r) => [r.id, r]));
  const dianCodes = new Map(rows.map((r) => [r.id, r.dian_tax_code]));
  const unitBases = new Map(rows.map((r) => [r.id, r.unit_basis]));

  const taxesOf = (variantId: string): AppliedTax[] =>
    assigned
      .filter((a) => a.variant_id === variantId)
      .map((a) => {
        const rate = byId.get(a.rate_id);
        if (!rate) {
          throw new SaleError(
            'TAX_NOT_CONFIGURED',
            `Falta la tarifa ${a.rate_id} del producto ${variantId}`,
          );
        }
        try {
          return { rate: resolveAssignedRate(rate, rates, at) };
        } catch (error) {
          if (error instanceof TaxEngineError) {
            throw new SaleError(
              'TAX_NOT_CONFIGURED',
              `El producto ${variantId} no tiene una tarifa vigente (${error.code})`,
            );
          }
          throw error;
        }
      });
  return {
    taxesOf,
    dianTaxCodeOf: (rateId) => dianCodes.get(rateId) ?? null,
    unitBasisOf: (rateId) => unitBases.get(rateId) ?? null,
  };
}

/** Error del motor al calcular la venta, en términos de la caja. */
function saleErrorFromTaxEngine(error: TaxEngineError): SaleError {
  switch (error.code) {
    case 'INVALID_RATE':
    case 'DUPLICATE_TAX':
    case 'NO_RATE_IN_EFFECT':
    case 'OVERLAPPING_RATES':
      return new SaleError(
        'TAX_NOT_CONFIGURED',
        `Impuestos mal configurados (${error.code})`,
      );
    case 'PER_UNIT_EXCEEDS_PRICE':
      return new SaleError(
        'TAX_EXCEEDS_PRICE',
        'Los impuestos por unidad superan el precio del producto',
      );
    default:
      return new SaleError(
        'INVALID_INPUT',
        `Cantidad o precio inválido (${error.code})`,
      );
  }
}

const TAX_KINDS: readonly string[] = [
  'VAT',
  'CONSUMPTION',
  'HEALTHY',
  'WITHHOLDING',
  'OTHER',
] satisfies readonly TaxKind[];
const TAX_CALCULATIONS: readonly string[] = [
  'PERCENT',
  'PER_UNIT',
] satisfies readonly TaxCalculation[];

/**
 * Fila local → tarifa del motor. Una clase o un cálculo que esta versión no
 * conoce (de un servidor más nuevo) no se adivina: bloquea la venta.
 */
function toTaxRateData(row: TaxRateRow): TaxRateData {
  if (
    !TAX_KINDS.includes(row.kind) ||
    !TAX_CALCULATIONS.includes(row.calculation)
  ) {
    throw new SaleError(
      'TAX_NOT_CONFIGURED',
      `La tarifa ${row.id} tiene una clase o un cálculo desconocido`,
    );
  }
  return {
    id: row.id,
    taxId: row.tax_id,
    taxCode: row.tax_code,
    kind: row.kind as TaxKind,
    name: row.name,
    calculation: row.calculation as TaxCalculation,
    rate: row.rate,
    amountPerUnit: row.amount_per_unit,
    unitBasis: row.unit_basis,
    seriesCode: row.series_code,
    validFrom: new Date(row.valid_from),
    validTo: row.valid_to ? new Date(row.valid_to) : null,
    // La caja guarda el borrado lógico como `active = 0`; para el motor basta
    // con que `deletedAt` no sea nulo.
    deletedAt: row.active === 1 ? null : new Date(row.valid_from),
  };
}
