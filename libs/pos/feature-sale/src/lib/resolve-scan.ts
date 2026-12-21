import { Decimal } from 'decimal.js';
import {
  DEFAULT_SCALE_LABEL_FORMAT,
  gs1LookupForms,
  hasValidGs1CheckDigit,
  isGs1Shaped,
  parseScaleLabel,
  type ScaleLabelFormat,
  type ScaleLabelValueKind,
} from '@mt-pos/shared-domain';
import type { LocalDatabase, LocalTransaction } from '@mt-pos/pos-sync';

/** Decimal propio (no toca la configuración global de decimal.js). */
const Qty = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

/** Escala de las cantidades de venta: Decimal(18,4). */
const QUANTITY_DECIMALS = 4;

/** Lo que vende un escaneo: lista para una línea de `completeSale`. */
export interface ScannedItem {
  readonly variantId: string;
  /** Cantidad como string decimal (hasta 4 decimales), sin ceros sobrantes. */
  readonly quantity: string;
  /**
   * BARCODE: código del producto o de su empaque (la cantidad es la del
   * empaque). SCALE_WEIGHT y SCALE_PRICE: etiqueta de báscula.
   */
  readonly source: 'BARCODE' | 'SCALE_WEIGHT' | 'SCALE_PRICE';
  /** El código tal como se leyó, sin espacios. */
  readonly code: string;
  /** Precio impreso en una etiqueta de precio, en pesos ("12350.00"). */
  readonly labelPrice?: string;
}

export type ScanErrorCode =
  | 'EMPTY_CODE'
  | 'INVALID_CHECK_DIGIT'
  | 'UNKNOWN_BARCODE'
  | 'UNKNOWN_PLU'
  | 'DUPLICATE_PLU'
  | 'PRODUCT_INACTIVE'
  | 'INVALID_SCALE_VALUE'
  /**
   * La terminal cambió de sucursal y la caja aún no recibe sus formatos de
   * báscula: las etiquetas se leen cuando termine la descarga.
   */
  | 'SCALE_FORMATS_PENDING';

/**
 * El código no se pudo vender. `code` es para la interfaz, que muestra el
 * mensaje por i18n (p. ej. INVALID_CHECK_DIGIT: «vuelva a escanear»).
 */
export class ScanError extends Error {
  override readonly name = 'ScanError';
  constructor(
    readonly code: ScanErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Convierte un código escaneado en variante y cantidad, **solo con la base
 * local** (regla 1: nunca consulta la red). En orden:
 *
 * 1. Código registrado (EAN-13, EAN-8, UPC, interno). Un UPC-A también se
 *    busca como EAN-13 con 0 delante. Un empaque vende `pack_quantity`.
 * 2. Si es un código GS1 con el dígito de control mal: error de lectura.
 * 3. Etiqueta de báscula con los formatos de la sucursal (sin formatos, el
 *    de por defecto): el PLU da la variante; el peso en gramos da los kilos,
 *    y el precio da la cantidad que vale ese precio.
 *
 * Un código registrado gana sobre la lectura como etiqueta: un código
 * interno que empiece por 2 no se confunde con una báscula.
 */
export async function resolveScan(
  db: LocalDatabase,
  rawCode: string,
): Promise<ScannedItem> {
  const code = rawCode.trim();
  if (code === '') {
    throw new ScanError('EMPTY_CODE', 'Código vacío');
  }
  return db.transaction(async (tx) => {
    const forms = gs1LookupForms(code);
    const [registered] = await tx.query<{
      variant_id: string;
      pack_quantity: string;
    }>(
      `SELECT variant_id, pack_quantity FROM barcode
        WHERE active = 1 AND kind <> 'SCALE_PLU'
          AND code IN (${forms.map(() => '?').join(', ')})
        ORDER BY CASE code WHEN ? THEN 0 ELSE 1 END
        LIMIT 1`,
      [...forms, code],
    );
    if (registered) {
      await sellableVariant(tx, registered.variant_id);
      return {
        variantId: registered.variant_id,
        quantity: normalizeQuantity(new Qty(registered.pack_quantity)),
        source: 'BARCODE',
        code,
      };
    }

    if (isGs1Shaped(code) && !hasValidGs1CheckDigit(code)) {
      throw new ScanError(
        'INVALID_CHECK_DIGIT',
        'El código no pasó el dígito de control: vuelva a escanear',
      );
    }

    const formats = await scaleLabelFormats(tx);
    if (formats === 'pending') {
      // Un EAN-13 sin registrar puede ser una etiqueta: no se lee con el
      // formato por defecto, que podría ser otro que el de la sucursal.
      throw /^\d{13}$/.test(code)
        ? new ScanError(
            'SCALE_FORMATS_PENDING',
            'Las etiquetas de báscula se leerán cuando la caja termine de descargar los datos de su sucursal',
          )
        : new ScanError('UNKNOWN_BARCODE', `Código desconocido: ${code}`);
    }
    const label = parseScaleLabel(code, formats);
    if (!label) {
      throw new ScanError('UNKNOWN_BARCODE', `Código desconocido: ${code}`);
    }
    const plus = await tx.query<{ variant_id: string }>(
      `SELECT DISTINCT variant_id FROM barcode
        WHERE active = 1 AND kind = 'SCALE_PLU' AND plu = ?
        ORDER BY variant_id LIMIT 2`,
      [label.plu],
    );
    // "1234" y "01234" son códigos distintos con el mismo PLU: si son de
    // productos distintos, no se adivina cuál vender.
    if (plus.length > 1) {
      throw new ScanError(
        'DUPLICATE_PLU',
        `El PLU ${label.plu} está asignado a más de un producto`,
      );
    }
    const [byPlu] = plus;
    if (!byPlu) {
      throw new ScanError(
        'UNKNOWN_PLU',
        `PLU de báscula desconocido: ${label.plu}`,
      );
    }
    const variant = await sellableVariant(tx, byPlu.variant_id);
    if (label.value <= 0) {
      throw new ScanError(
        'INVALID_SCALE_VALUE',
        'La etiqueta de báscula no trae peso ni precio',
      );
    }
    if (label.format.valueKind === 'WEIGHT') {
      // Gramos → kilos: el precio de un pesable es por kilo.
      return {
        variantId: byPlu.variant_id,
        quantity: normalizeQuantity(new Qty(label.value).div(1000)),
        source: 'SCALE_WEIGHT',
        code,
      };
    }
    const unitPrice = new Qty(variant.price);
    if (unitPrice.lte(0)) {
      throw new ScanError(
        'INVALID_SCALE_VALUE',
        'El producto no tiene precio para leer la etiqueta de precio',
      );
    }
    // La cantidad se trunca a 4 decimales, nunca hacia arriba (decidido el 19
    // dic 2026): el total de la línea nunca supera el precio impreso, que es
    // lo que el cliente debe pagar como máximo (Estatuto del Consumidor). Puede
    // quedar por debajo en menos de precio × 0,0001. Redondear al más cercano
    // cobraba de más: $2.000 a $3.000/kg daba 0,6667 kg = $2.000,10.
    const quantity = new Qty(label.value)
      .div(unitPrice)
      .toDecimalPlaces(QUANTITY_DECIMALS, Decimal.ROUND_DOWN);
    if (quantity.lte(0)) {
      throw new ScanError(
        'INVALID_SCALE_VALUE',
        'El precio de la etiqueta es menor que la cantidad mínima',
      );
    }
    return {
      variantId: byPlu.variant_id,
      quantity: normalizeQuantity(quantity),
      source: 'SCALE_PRICE',
      code,
      labelPrice: new Qty(label.value).toFixed(2),
    };
  });
}

/** La variante existe en el catálogo local y se puede vender. */
async function sellableVariant(
  tx: LocalTransaction,
  variantId: string,
): Promise<{ price: string }> {
  const [variant] = await tx.query<{
    price: string;
    name: string;
    active: number;
  }>('SELECT price, name, active FROM catalog_variant WHERE id = ?', [
    variantId,
  ]);
  if (!variant || variant.active !== 1 || variant.name.trim() === '') {
    throw new ScanError(
      'PRODUCT_INACTIVE',
      'El producto de este código no está disponible para la venta',
    );
  }
  return variant;
}

/**
 * Formatos activos de la sucursal. Si el servidor nunca envió ninguno, el de
 * por defecto; si los envió y todos están inactivos, ninguno: la sucursal
 * apagó la lectura de etiquetas. `pending` si la terminal cambió de sucursal
 * y la recarga no ha terminado (no se sabe cuáles son).
 */
async function scaleLabelFormats(
  tx: LocalTransaction,
): Promise<ScaleLabelFormat[] | 'pending'> {
  const [state] = await tx.query<{ pending: string | null }>(
    'SELECT scale_formats_pending_since AS pending FROM sync_state WHERE id = 1',
    [],
  );
  if (state?.pending) return 'pending';
  const rows = await tx.query<{
    prefix: string;
    plu_length: number;
    value_length: number;
    value_kind: string;
    active: number;
  }>(
    'SELECT prefix, plu_length, value_length, value_kind, active FROM scale_label_format',
    [],
  );
  if (rows.length === 0) return [DEFAULT_SCALE_LABEL_FORMAT];
  return rows
    .filter((r) => r.active === 1)
    .map((r) => ({
      prefix: r.prefix,
      pluLength: r.plu_length,
      valueLength: r.value_length,
      valueKind: r.value_kind as ScaleLabelValueKind,
    }));
}

/** 4 decimales como máximo, sin ceros sobrantes: "6.0000" → "6". */
function normalizeQuantity(value: Decimal): string {
  return value.toDecimalPlaces(QUANTITY_DECIMALS).toFixed();
}
