/**
 * Imprimir el tiquete de una venta ya confirmada (docs/specs/hardware.md §7).
 * Corre donde está la base, después del commit y fuera de él. No lanza: nada
 * de la impresión puede parecer un fallo de la venta (regla 1).
 */
import { canOn } from '@mt-pos/shared-authz';
import { BACKGROUND_TRANSACTION, type LocalDatabase } from '@mt-pos/pos-sync';
import {
  MAX_PRINT_LABEL,
  renderReceipt,
  type PrintQueue,
} from '@mt-pos/pos-hardware';
import { loadAbility } from './cashier-session';
import { RECEIPT_TEXTS_ES_CO, type ReceiptTexts } from './receipt-texts';
import { loadSaleReceipt } from './sale-receipt';

export type PrintReceiptStatus =
  | 'QUEUED'
  /** Sigue en la cola, en espera o por revisar: se resuelve en `/impresion`. */
  | 'ALREADY_QUEUED'
  /** Ya salió, o pudo haber salido. Otro se pide con `reprintSaleReceipt`. */
  | 'ALREADY_PRINTED'
  /** La caja no tiene una impresora de tiquetes. */
  | 'NO_PRINTER'
  | 'UNKNOWN_SALE'
  /** Quien lo pide no puede ver esa venta. */
  | 'NOT_ALLOWED'
  /** No se pudo armar o guardar. La venta sigue confirmada. */
  | 'FAILED';

export interface PrintReceiptContext {
  readonly db: LocalDatabase;
  /** La cola de esta misma base. */
  readonly queue: Pick<PrintQueue, 'enqueueReceipt'>;
  readonly now: () => Date;
  /** Detalle de un `FAILED`, para el registro del envoltorio. */
  readonly onError?: (error: unknown) => void;
  readonly texts?: ReceiptTexts;
}

/**
 * El original de una venta. Se llama después de `completeSale`, también con
 * `replayed: true`, y cuando `resolvePendingSale` responde `CONFIRMED`: si ya
 * salió no hace nada, y si la caja se apagó antes de imprimirlo, sale ahora.
 *
 * El cobro guardado en `localStorage` se borra después de esta respuesta: es lo
 * único que recupera el tiquete si la caja se apaga antes de encolarlo.
 */
export function printSaleReceipt(
  ctx: PrintReceiptContext,
  saleId: string,
): Promise<PrintReceiptStatus> {
  return run(ctx, saleId, null);
}

/**
 * Otro tiquete de la misma venta: «COPIA» si ya salió o pudo haber salido uno.
 * `userId` es quien entró con su PIN; el puente nunca lo toma de la ventana
 * sin verificar. No consume consecutivo ni crea documento fiscal.
 */
export function reprintSaleReceipt(
  ctx: PrintReceiptContext,
  request: { readonly saleId: string; readonly userId: string },
): Promise<PrintReceiptStatus> {
  return run(ctx, request.saleId, request.userId);
}

async function run(
  ctx: PrintReceiptContext,
  saleId: string,
  /** Quien pide la reimpresión; `null` si es la impresión del cobro. */
  reprintBy: string | null,
): Promise<PrintReceiptStatus> {
  const texts = ctx.texts ?? RECEIPT_TEXTS_ES_CO;
  try {
    const [sale, allowed] = await ctx.db.transaction(async (tx) => {
      const [row] = await tx.query<{ cashier_id: string }>(
        'SELECT cashier_id FROM sale WHERE id = ?',
        [saleId],
      );
      if (!row || reprintBy === null) return [row, true] as const;
      const ability = await loadAbility(tx, reprintBy);
      const fields = { cashierId: row.cashier_id };
      return [row, canOn(ability, 'read', 'Sale', fields)] as const;
    }, BACKGROUND_TRANSACTION); // Si vence, no arrastra a un cobro que espera.
    if (!sale) return 'UNKNOWN_SALE';
    if (!allowed) return 'NOT_ALLOWED';
    return await ctx.queue.enqueueReceipt({
      saleId,
      requestedBy: reprintBy ?? sale.cashier_id,
      allowCopy: reprintBy !== null,
      build: async (tx, { profile, isCopy }) => {
        const receipt = await loadSaleReceipt(tx, saleId, {
          texts,
          copyAt: isCopy ? ctx.now() : null,
        });
        if (!receipt) throw new Error('La venta no está en la caja');
        return {
          bytes: renderReceipt(receipt.document, profile),
          label: receipt.documentNumber.slice(0, MAX_PRINT_LABEL),
        };
      },
    });
  } catch (error) {
    ctx.onError?.(error);
    return 'FAILED';
  }
}
