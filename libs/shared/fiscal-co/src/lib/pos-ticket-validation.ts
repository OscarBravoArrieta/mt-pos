/**
 * Validación del tiquete POS y de su nota de ajuste contra las reglas del Anexo
 * DEE v1.0 (§8.2 y §8.12.1). Los montos siguen las mismas reglas en los dos: se
 * citan las del tiquete (DEAX07, DEAV06...) y las de la nota terminan igual
 * (NAAX07, NAAV06...).
 * No corrige nada: si un monto no cumple una regla de la DIAN, rechaza con
 * `FiscalError` antes de imprimir, porque el rechazo al transmitir llegaría
 * con el cliente ya ido.
 *
 * Los mensajes nunca repiten la identificación ni el nombre del comprador.
 */
import { hasValidGs1CheckDigit } from '@mt-pos/shared-domain';
import { SUPPORTED_TAX_SCHEMES, type TaxCalculationKind } from './dian-codes';
import { FiscalError, type FiscalErrorCode } from './fiscal-error';
import {
  type Fixed,
  formatFixed,
  PRODUCT_SCALE,
  sum,
  toFixed,
  xpathRound,
} from './fixed-decimal';
import type {
  PosLine,
  PosLineTax,
  PosTaxSubtotal,
  PosTotals,
} from './pos-ticket-types';

/** Decimal validado: texto para el XML y valor exacto para comparar. */
export interface Dec {
  readonly text: string;
  readonly fixed: Fixed;
}

export interface CheckedTax {
  readonly schemeId: string;
  readonly name: string;
  readonly kind: TaxCalculationKind;
  readonly percent?: Dec;
  readonly perUnitAmount?: Dec;
  readonly baseUnitMeasure?: {
    readonly quantity: Dec;
    readonly unitCode: string;
  };
  readonly taxable: Dec;
  readonly amount: Dec;
  /** Tributo y tarifa: agrupa las líneas en el resumen del documento. */
  readonly key: string;
}

export interface CheckedLine {
  readonly quantity: Dec;
  readonly unitCode: string;
  readonly description: string;
  readonly sellerCode?: string;
  readonly gtin?: string;
  readonly unitPrice: Dec;
  readonly lineExtension: Dec;
  readonly discount?: {
    readonly amount: Dec;
    readonly baseAmount: Dec;
    readonly percent: Dec;
    readonly reason?: string;
  };
  /** Agrupados por tributo, en orden de identificador (un `TaxTotal` por tributo). */
  readonly taxTotals: readonly TaxGroup[];
}

export interface TaxGroup {
  readonly schemeId: string;
  readonly amount: Dec;
  readonly subtotals: readonly CheckedTax[];
}

export interface CheckedTotals {
  readonly lineExtension: Dec;
  readonly taxExclusive: Dec;
  readonly taxInclusive: Dec;
  readonly payable: Dec;
}

// --- Valores básicos ---------------------------------------------------------

const decimalPattern = (decimals: number) =>
  new RegExp(`^(0|[1-9]\\d{0,14})(\\.\\d{1,${decimals}})?$`);
const MONEY = decimalPattern(2);
const QUANTITY = decimalPattern(4);
const PRICE = decimalPattern(6);

function fail(code: FiscalErrorCode, message: string): never {
  throw new FiscalError(code, message);
}

function decimal(
  value: unknown,
  field: string,
  pattern: RegExp,
  decimals: number,
  code: FiscalErrorCode = 'INVALID_AMOUNT',
): Dec {
  if (typeof value !== 'string' || !pattern.test(value)) {
    fail(
      code,
      `${field}: "${String(value)}" no es un valor válido (texto sin signo ni separadores de miles, máximo ${decimals} decimales)`,
    );
  }
  const fixed = toFixed(value);
  return { fixed, text: formatFixed(fixed, decimals) };
}

/** Monto en pesos con 2 decimales. */
export const money = (value: unknown, field: string): Dec =>
  decimal(value, field, MONEY, 2);

/** Precio con hasta 6 decimales. */
export const price = (value: unknown, field: string): Dec =>
  decimal(value, field, PRICE, 6);

function positive(dec: Dec, field: string, code: FiscalErrorCode): Dec {
  if (dec.fixed <= 0n) fail(code, `${field}: debe ser mayor que cero`);
  return dec;
}

const RATE = decimalPattern(4);

/**
 * Valor que el motor de impuestos copia de la tarifa (`Decimal(9,4)`, p. ej.
 * `19.0000` o `73.0000`): admite 4 decimales, pero el XML lleva 2, así que
 * rechaza cifras significativas después de la segunda.
 */
function rateValue(value: unknown, field: string, code: FiscalErrorCode): Dec {
  const dec = decimal(value, field, RATE, 4, code);
  if (dec.fixed % 10n ** 4n !== 0n) {
    fail(
      code,
      `${field}: "${String(value)}" tiene más de dos decimales significativos`,
    );
  }
  return { fixed: dec.fixed, text: formatFixed(dec.fixed, 2) };
}

function percentage(value: unknown, field: string, code: FiscalErrorCode): Dec {
  const dec = rateValue(value, field, code);
  if (dec.fixed > toFixed('100')) fail(code, `${field}: supera 100`);
  return dec;
}

/** Texto libre del documento, con la longitud del anexo. El mensaje no repite el valor. */
export function text(
  value: unknown,
  field: string,
  max: number,
  min = 1,
): string {
  if (
    typeof value !== 'string' ||
    value.trim().length < min ||
    value.length > max
  ) {
    fail(
      'INVALID_TEXT',
      min > 1
        ? `${field}: debe ser un texto de ${min} a ${max} caracteres`
        : `${field}: vacío, no es texto o supera ${max} caracteres`,
    );
  }
  return value;
}

export function optionalText(
  value: unknown,
  field: string,
  max: number,
): string | undefined {
  // null (p. ej. desde SQLite) equivale a ausente.
  return value == null ? undefined : text(value, field, max);
}

/**
 * Código que debe coincidir con un patrón o una lista del anexo.
 * `personal`: es una identificación (el NIT de una persona natural es su
 * cédula), así que el mensaje no repite el valor.
 */
export function code(
  value: unknown,
  field: string,
  allowed: RegExp | readonly string[],
  options: {
    readonly personal?: boolean;
    readonly error?: FiscalErrorCode;
  } = {},
): string {
  const ok =
    typeof value === 'string' &&
    (allowed instanceof RegExp ? allowed.test(value) : allowed.includes(value));
  if (!ok) {
    fail(
      options.error ??
        (options.personal ? 'INVALID_IDENTIFICATION' : 'INVALID_CODE'),
      options.personal
        ? `${field}: no es una identificación válida (solo dígitos, sin DV)`
        : `${field}: "${String(value)}" no es un código válido`,
    );
  }
  return value as string;
}

// --- Líneas ------------------------------------------------------------------

const UNIT_CODE = /^[A-Z0-9]{1,3}$/;

function checkTax(
  tax: PosLineTax,
  field: string,
  /** Para la línea: cantidad facturada (DEAX07, tributo por unidad). */
  quantity: Dec | null,
): CheckedTax {
  const schemeId: unknown = tax?.schemeId;
  const scheme =
    typeof schemeId === 'string' &&
    Object.hasOwn(SUPPORTED_TAX_SCHEMES, schemeId)
      ? SUPPORTED_TAX_SCHEMES[schemeId]
      : undefined;
  if (!scheme) {
    fail(
      'UNSUPPORTED_TAX',
      `${field}.schemeId: "${String(schemeId)}" no está soportado`,
    );
  }
  if (tax.kind !== scheme.kind) {
    fail(
      'INVALID_TAX',
      `${field}: el tributo ${String(schemeId)} se calcula como ${scheme.kind}`,
    );
  }
  const amount = money(tax.taxAmount, `${field}.taxAmount`);
  if (tax.kind === 'percent') {
    const percent = percentage(tax.percent, `${field}.percent`, 'INVALID_TAX');
    const taxable = money(tax.taxableAmount, `${field}.taxableAmount`);
    // DEAS07 / DEAX07: round(TaxAmount) = round(TaxableAmount × Percent / 100).
    const expected = xpathRound(
      taxable.fixed * percent.fixed,
      PRODUCT_SCALE + 2,
    );
    if (xpathRound(amount.fixed) !== expected) {
      fail(
        'INVALID_TAX',
        `${field}: el impuesto no corresponde a base × tarifa (DEAX07)`,
      );
    }
    return {
      schemeId: schemeId as string,
      name: scheme.name,
      kind: 'percent',
      percent,
      taxable,
      amount,
      key: `${String(schemeId)}|p${percent.text}`,
    };
  }
  const perUnitAmount = rateValue(
    tax.perUnitAmount,
    `${field}.perUnitAmount`,
    'INVALID_AMOUNT',
  );
  const taxable = decimal(
    tax.taxableAmount,
    `${field}.taxableAmount`,
    QUANTITY,
    4,
  );
  const base = tax.baseUnitMeasure;
  const baseUnitMeasure = {
    quantity: positive(
      decimal(
        base?.quantity,
        `${field}.baseUnitMeasure.quantity`,
        QUANTITY,
        4,
        'INVALID_TAX',
      ),
      `${field}.baseUnitMeasure.quantity`,
      'INVALID_TAX',
    ),
    unitCode: code(
      base?.unitCode,
      `${field}.baseUnitMeasure.unitCode`,
      UNIT_CODE,
    ),
  };
  // DEAX07 (línea): TaxAmount = PerUnitAmount × InvoicedQuantity.
  // DEAS07 (documento): TaxAmount = PerUnitAmount × TaxableAmount.
  const units = quantity ?? taxable;
  if (
    xpathRound(amount.fixed) !==
    xpathRound(perUnitAmount.fixed * units.fixed, PRODUCT_SCALE)
  ) {
    fail(
      'INVALID_TAX',
      `${field}: el impuesto no corresponde a valor por unidad × unidades (DEAX07)`,
    );
  }
  return {
    schemeId: schemeId as string,
    name: scheme.name,
    kind: 'perUnit',
    perUnitAmount,
    baseUnitMeasure,
    taxable,
    amount,
    key: `${String(schemeId)}|u${perUnitAmount.text}`,
  };
}

/** Un `TaxTotal` por tributo; dentro, un subtotal por tarifa (DEAS01, DEAX01). */
function groupByScheme(
  taxes: readonly CheckedTax[],
  field: string,
): TaxGroup[] {
  const keys = new Set<string>();
  for (const tax of taxes) {
    if (keys.has(tax.key))
      fail('INVALID_TAX', `${field}: tributo y tarifa repetidos`);
    keys.add(tax.key);
  }
  const schemes = [...new Set(taxes.map((tax) => tax.schemeId))].sort();
  return schemes.map((schemeId) => {
    const subtotals = taxes.filter((tax) => tax.schemeId === schemeId);
    const total = sum(subtotals.map((tax) => tax.amount.fixed));
    return {
      schemeId,
      subtotals,
      amount: { fixed: total, text: formatFixed(total, 2) },
    };
  });
}

function checkLine(line: PosLine, index: number): CheckedLine {
  const field = `lines[${index}]`;
  if (typeof line !== 'object' || line === null)
    fail('INVALID_LINE', `${field}: falta la línea`);
  const quantity = positive(
    decimal(line.quantity, `${field}.quantity`, QUANTITY, 4, 'INVALID_LINE'),
    `${field}.quantity`,
    'INVALID_LINE',
  );
  const unitPrice = price(line.unitPrice, `${field}.unitPrice`);
  const lineExtension = money(
    line.lineExtensionAmount,
    `${field}.lineExtensionAmount`,
  );

  let discount: CheckedLine['discount'];
  if (line.discount != null) {
    if (typeof line.discount !== 'object') {
      fail('INVALID_LINE', `${field}.discount: no es un descuento`);
    }
    const amount = positive(
      money(line.discount.amount, `${field}.discount.amount`),
      `${field}.discount.amount`,
      'INVALID_LINE',
    );
    const baseAmount = money(
      line.discount.baseAmount,
      `${field}.discount.baseAmount`,
    );
    // DEBE06: un descuento no puede superar su base.
    if (amount.fixed > baseAmount.fixed) {
      fail('INVALID_LINE', `${field}.discount: el descuento supera su base`);
    }
    discount = {
      amount,
      baseAmount,
      percent: percentage(
        line.discount.percent,
        `${field}.discount.percent`,
        'INVALID_LINE',
      ),
      reason: optionalText(
        line.discount.reason,
        `${field}.discount.reason`,
        500,
      ),
    };
  }

  // DEAV06: round(LineExtensionAmount) = round(PriceAmount × BaseQuantity − descuentos).
  // El anexo escribe la rama sin descuentos sin round(); se valida igual que las
  // demás ramas (ver docs/specs/fiscal.md, «Ambigüedades del anexo»).
  const gross = unitPrice.fixed * quantity.fixed;
  const discountScaled = (discount?.amount.fixed ?? 0n) * 10n ** 6n;
  if (
    xpathRound(gross - discountScaled, PRODUCT_SCALE) !==
    xpathRound(lineExtension.fixed)
  ) {
    fail(
      'INVALID_LINE',
      `${field}: el valor de la línea no corresponde a precio × cantidad − descuento (DEAV06)`,
    );
  }

  if (!Array.isArray(line.taxes))
    fail('INVALID_TAX', `${field}.taxes: falta la lista`);
  const taxes = line.taxes.map((tax, i) =>
    checkTax(tax, `${field}.taxes[${i}]`, quantity),
  );

  const gtin: unknown = line.gtin ?? undefined;
  // DEAZ10: un código propio digitado como GTIN no sigue el estándar 010.
  if (
    gtin !== undefined &&
    (typeof gtin !== 'string' || !hasValidGs1CheckDigit(gtin))
  ) {
    fail(
      'INVALID_CODE',
      `${field}.gtin: "${String(gtin)}" no es un GTIN de 8, 12, 13 o 14 dígitos con su dígito de control (DEAZ10)`,
    );
  }
  const sellerCode = optionalText(line.sellerCode, `${field}.sellerCode`, 50);
  // DEAZ09: sin StandardItemIdentification la DIAN rechaza el documento.
  if (gtin === undefined && sellerCode === undefined) {
    fail(
      'INVALID_LINE',
      `${field}: indique el código interno o el GTIN del producto (DEAZ09)`,
    );
  }
  return {
    quantity,
    unitCode: code(line.unitCode, `${field}.unitCode`, UNIT_CODE),
    description: text(line.description, `${field}.description`, 300),
    sellerCode,
    gtin: gtin?.padStart(14, '0'),
    unitPrice,
    lineExtension,
    discount,
    taxTotals: groupByScheme(taxes, `${field}.taxes`),
  };
}

// --- Documento ---------------------------------------------------------------

export interface CheckedAmounts {
  readonly lines: readonly CheckedLine[];
  readonly taxes: readonly TaxGroup[];
  readonly totals: CheckedTotals;
  /** `TaxTotal` de los tributos 01 y 04 (`0.00` si no hay): van en el CUDE. */
  readonly iva: string;
  readonly inc: string;
  /** Suma de los tributos distintos de 01 (`ValOtroIm` del QR). */
  readonly others: string;
}

/** Valida líneas, resumen de tributos y totales del documento. */
export function checkAmounts(doc: {
  readonly lines: readonly PosLine[];
  readonly taxSubtotals: readonly PosTaxSubtotal[];
  readonly totals: PosTotals;
}): CheckedAmounts {
  if (!Array.isArray(doc.lines) || doc.lines.length === 0) {
    fail('INVALID_LINE', 'lines: el documento necesita al menos una línea');
  }
  const lines = doc.lines.map(checkLine);
  const taxes = checkDocumentTaxes(doc.taxSubtotals, lines);
  const totals = checkTotals(doc.totals, lines, taxes);
  const taxAmount = (schemeId: string) =>
    taxes.find((group) => group.schemeId === schemeId)?.amount.text ?? '0.00';
  return {
    lines,
    taxes,
    totals,
    iva: taxAmount('01'),
    inc: taxAmount('04'),
    others: formatFixed(
      sum(
        taxes
          .filter((group) => group.schemeId !== '01')
          .map((group) => group.amount.fixed),
      ),
      2,
    ),
  };
}

/**
 * Resumen por tributo y tarifa. Cada fila debe ser la suma exacta de las
 * líneas con ese tributo y tarifa, y no puede sobrar ni faltar ninguna: es lo
 * que entrega `taxSummary` del motor de impuestos.
 */
function checkDocumentTaxes(
  rows: readonly PosTaxSubtotal[],
  lines: readonly CheckedLine[],
): TaxGroup[] {
  if (!Array.isArray(rows)) fail('INVALID_TAX', 'taxSubtotals: falta la lista');
  const checked = rows.map((row, i) =>
    checkTax(row, `taxSubtotals[${i}]`, null),
  );
  const groups = groupByScheme(checked, 'taxSubtotals');

  const fromLines = new Map<string, { taxable: Fixed; amount: Fixed }>();
  for (const line of lines) {
    for (const tax of line.taxTotals.flatMap((group) => group.subtotals)) {
      const acc = fromLines.get(tax.key) ?? { taxable: 0n, amount: 0n };
      fromLines.set(tax.key, {
        taxable: acc.taxable + tax.taxable.fixed,
        amount: acc.amount + tax.amount.fixed,
      });
    }
  }
  for (const tax of checked) {
    const acc = fromLines.get(tax.key);
    if (
      !acc ||
      acc.taxable !== tax.taxable.fixed ||
      acc.amount !== tax.amount.fixed
    ) {
      fail(
        'INCONSISTENT_TOTALS',
        `taxSubtotals: el tributo ${tax.schemeId} no es la suma de sus líneas`,
      );
    }
    fromLines.delete(tax.key);
  }
  if (fromLines.size > 0) {
    fail(
      'INCONSISTENT_TOTALS',
      'taxSubtotals: falta un tributo que tienen las líneas',
    );
  }
  return groups;
}

function checkTotals(
  totals: PosTotals,
  lines: readonly CheckedLine[],
  taxes: readonly TaxGroup[],
): CheckedTotals {
  if (typeof totals !== 'object' || totals === null) {
    fail('INCONSISTENT_TOTALS', 'totals: faltan los totales');
  }
  const lineExtension = money(
    totals.lineExtensionAmount,
    'totals.lineExtensionAmount',
  );
  const taxExclusive = money(
    totals.taxExclusiveAmount,
    'totals.taxExclusiveAmount',
  );
  const taxInclusive = money(
    totals.taxInclusiveAmount,
    'totals.taxInclusiveAmount',
  );
  const payable = money(totals.payableAmount, 'totals.payableAmount');

  // DEAU02. Exacta: el motor suma las líneas sin redondear.
  if (
    lineExtension.fixed !== sum(lines.map((line) => line.lineExtension.fixed))
  ) {
    fail(
      'INCONSISTENT_TOTALS',
      'totals.lineExtensionAmount: no es la suma de las líneas (DEAU02)',
    );
  }
  // DEAU04: suma de las bases del primer TaxTotal de cada línea. Un tributo
  // por unidad (bolsas) informa unidades, no pesos: no cuenta como base
  // (ver docs/specs/fiscal.md, «Ambigüedades del anexo»).
  const firstBases = sum(
    lines.map((line) =>
      sum(
        line.taxTotals
          .find((group) => group.subtotals[0]?.kind === 'percent')
          ?.subtotals.map((tax) => tax.taxable.fixed) ?? [],
      ),
    ),
  );
  if (xpathRound(taxExclusive.fixed) !== xpathRound(firstBases)) {
    fail(
      'INCONSISTENT_TOTALS',
      'totals.taxExclusiveAmount: no es la suma de las bases gravables (DEAU04)',
    );
  }
  // DEAU06.
  const taxTotal = sum(taxes.map((group) => group.amount.fixed));
  if (
    xpathRound(taxInclusive.fixed) !==
    xpathRound(lineExtension.fixed + taxTotal)
  ) {
    fail(
      'INCONSISTENT_TOTALS',
      'totals.taxInclusiveAmount: no es valor bruto más tributos (DEAU06)',
    );
  }
  // DEAU14, sin cargos ni descuentos de documento.
  if (xpathRound(payable.fixed) !== xpathRound(taxInclusive.fixed)) {
    fail(
      'INCONSISTENT_TOTALS',
      'totals.payableAmount: no corresponde a valor bruto más tributos (DEAU14)',
    );
  }
  return { lineExtension, taxExclusive, taxInclusive, payable };
}
