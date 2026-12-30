import { isUuid, isUuidV7, newId } from '@mt-pos/shared-domain';
import type { LocalDatabase } from '@mt-pos/pos-sync';
import {
  loadSale,
  type CompleteSaleInput,
  type ConfirmedSale,
} from './complete-sale';

/**
 * Cobro en curso tras un reinicio (docs/specs/dispositivos.md, «Ventas
 * idempotentes»). La pantalla de venta, en cada intento y en este orden:
 *
 * 1. `beginCharge(db, input)`: marca en la base que este intento empezó aquí
 *    y devuelve el `PendingSale` (el pedido y el token del intento).
 * 2. Guarda ese `PendingSale` en `localStorage` (el pedido completo, no el
 *    carrito).
 * 3. Llama a `completeSale(db, ctx, input)`, que borra la marca al cerrar.
 * 4. Llama a `printSaleReceipt`, que no espera a la impresora, y **después**
 *    de su respuesta borra `localStorage`. Si `completeSale` falló
 *    y no se va a reintentar, llama a `abandonCharge` **después** de borrar
 *    `localStorage`: al revés, un cierre entre los dos pasos dejaría un cobro
 *    guardado sin su marca y daría un «desconocido» en falso.
 *
 * Al arrancar con algo en `localStorage`, `resolvePendingSale` dice si el
 * cobro se confirmó, no ocurrió (reintentar: otra vez desde el paso 1, con el
 * mismo `input`) o no se sabe.
 */

/** Cuánto se guarda una marca de cobro que nadie resolvió. */
const ABANDONED_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** Lo que la pantalla guarda en `localStorage` en cada intento de cobro. */
export interface PendingSale {
  readonly input: CompleteSaleInput;
  /** Token de este intento; la marca de la base debe tener el mismo. */
  readonly attemptId: string;
}

/** Por qué un cobro en curso que no aparece no puede darse por no ocurrido. */
export type PendingSaleUnknownReason =
  /** La caja está bloqueada por base vieja (`stale_since`). */
  | 'STALE_LOCAL_DATA'
  /**
   * La base no tiene la marca del último intento (sin marca, o con la de un
   * intento anterior): no es la misma base en que se intentó cobrar (base
   * nueva, caja re-enrolada, respaldo restaurado).
   */
  | 'NOT_STARTED_IN_THIS_DATABASE'
  /** Lo guardado en `localStorage` no se puede leer. */
  | 'INVALID_PENDING_SALE';

export type PendingSaleResolution =
  /** El cobro se confirmó: mostrar esta venta y borrar el cobro en curso. */
  | { readonly status: 'CONFIRMED'; readonly sale: ConfirmedSale }
  /**
   * El último intento no ocurrió en esta base: reintentar con el mismo
   * `input`, empezando otra vez por `beginCharge`.
   */
  | { readonly status: 'NOT_FOUND'; readonly input: CompleteSaleInput }
  /**
   * No se sabe: la venta pudo quedar en una base que ya no está y estar en el
   * servidor. No reintentar ni cobrar en otra caja; consultar a soporte.
   */
  | { readonly status: 'UNKNOWN'; readonly reason: PendingSaleUnknownReason };

/**
 * Marca, en su propia transacción, que un intento de cobro de `input.saleId`
 * empezó en esta base, con un token nuevo que reemplaza el del intento
 * anterior. Va antes de guardar el cobro en `localStorage` y de llamar a
 * `completeSale`. Aprovecha para borrar marcas de más de 7 días que nadie
 * resolvió.
 *
 * El token acota la ventana de doble cobro al último intento: un respaldo
 * tomado entre dos intentos trae el token viejo y da «desconocido», no «no
 * ocurrió». Si la app se cierra entre este paso y guardar en `localStorage`,
 * lo guardado tiene el token anterior y también da «desconocido»: el lado
 * seguro.
 */
export async function beginCharge(
  db: LocalDatabase,
  input: CompleteSaleInput,
  now: Date = new Date(),
): Promise<PendingSale> {
  if (!isUuidV7(input.saleId)) {
    throw new Error('Identificador de venta inválido');
  }
  const attemptId = newId();
  await db.transaction(async (tx) => {
    await tx.execute(
      'DELETE FROM pending_charge WHERE started_at < ? AND sale_id <> ?',
      [
        new Date(now.getTime() - ABANDONED_AFTER_MS).toISOString(),
        input.saleId,
      ],
    );
    await tx.execute(
      `INSERT INTO pending_charge (sale_id, attempt_id, started_at) VALUES (?, ?, ?)
       ON CONFLICT (sale_id) DO UPDATE SET
         attempt_id = excluded.attempt_id,
         started_at = excluded.started_at`,
      [input.saleId, attemptId, now.toISOString()],
    );
  });
  return { input, attemptId };
}

/**
 * Borra la marca de un cobro que falló y no se va a reintentar (p. ej. pago
 * insuficiente y el cajero cambió el carrito). No toca ninguna venta.
 */
export async function abandonCharge(
  db: LocalDatabase,
  saleId: string,
): Promise<void> {
  await db.transaction((tx) =>
    tx.execute('DELETE FROM pending_charge WHERE sale_id = ?', [saleId]),
  );
}

/**
 * Qué pasó con un cobro que quedó en el aire (WebView recargado, app
 * reiniciada), sin escribir nada. `stored` es el `PendingSale` que la
 * pantalla guardó en `localStorage`.
 *
 * - La venta está: se confirmó.
 * - No está, y la caja está marcada como base vieja: desconocido.
 * - No está, y la marca falta o es de otro intento: desconocido. Esta base no
 *   es la misma en que se hizo el último intento.
 * - No está, y la marca es la del último intento: no ocurrió; se reintenta.
 *
 * Límite: un respaldo tomado justo entre el último `beginCharge` y su COMMIT
 * trae la marca sin la venta y da «no ocurrió». Si la venta quedó en la base
 * perdida y llegó al servidor, el reintento llega como `SALE_ID_EXISTS` y va
 * a revisión (docs/specs/protocolo-sync.md).
 */
export async function resolvePendingSale(
  db: LocalDatabase,
  stored: unknown,
): Promise<PendingSaleResolution> {
  if (!isPendingSale(stored)) {
    return { status: 'UNKNOWN', reason: 'INVALID_PENDING_SALE' };
  }
  const { input, attemptId } = stored;
  // Todo en una transacción: si un `completeSale` en curso (la base vive en
  // el proceso principal y solo se recargó la ventana) cerrara entre dos
  // lecturas, se vería sin venta y sin marca, y daría «desconocido» en falso.
  return db.transaction(async (tx): Promise<PendingSaleResolution> => {
    const found = await loadSale(tx, input.saleId);
    if (found) return { status: 'CONFIRMED', sale: found.sale };
    const [state] = await tx.query<{ stale_since: string | null }>(
      'SELECT stale_since FROM sync_state WHERE id = 1',
      [],
    );
    if (state?.stale_since) {
      return { status: 'UNKNOWN', reason: 'STALE_LOCAL_DATA' };
    }
    const [mark] = await tx.query<{ attempt_id: string }>(
      'SELECT attempt_id FROM pending_charge WHERE sale_id = ?',
      [input.saleId],
    );
    return mark?.attempt_id === attemptId
      ? { status: 'NOT_FOUND', input }
      : { status: 'UNKNOWN', reason: 'NOT_STARTED_IN_THIS_DATABASE' };
  });
}

/**
 * Lo guardado viene de `localStorage`: se revisa la forma antes de usarlo.
 * Los valores del pedido los valida `completeSale` al reintentar.
 */
function isPendingSale(value: unknown): value is PendingSale {
  if (typeof value !== 'object' || value === null) return false;
  const { input, attemptId } = value as {
    input?: unknown;
    attemptId?: unknown;
  };
  return (
    typeof attemptId === 'string' && isUuid(attemptId) && isStoredInput(input)
  );
}

function isStoredInput(value: unknown): value is CompleteSaleInput {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<Record<keyof CompleteSaleInput, unknown>>;
  const payment = v.payment as { paymentMethodId?: unknown } | null;
  return (
    typeof v.saleId === 'string' &&
    isUuid(v.saleId) &&
    typeof v.cashierId === 'string' &&
    Array.isArray(v.lines) &&
    v.lines.every(
      (l: unknown) =>
        typeof l === 'object' &&
        l !== null &&
        typeof (l as { variantId?: unknown }).variantId === 'string' &&
        typeof (l as { quantity?: unknown }).quantity === 'string',
    ) &&
    typeof payment === 'object' &&
    payment !== null &&
    typeof payment.paymentMethodId === 'string'
  );
}
