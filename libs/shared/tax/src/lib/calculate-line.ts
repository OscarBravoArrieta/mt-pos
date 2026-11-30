import { TaxEngineError } from './errors';
import {
  type Dec,
  HUNDRED,
  ONE,
  SCALE,
  ZERO,
  formatMoney,
  formatQuantity,
  formatRate,
  parseDecimal,
  round2,
  round4,
  sum,
} from './money';
import type {
  AppliedTax,
  LineTaxResult,
  TaxLineInput,
  TaxLineResult,
  TaxRateData,
} from './types';

interface PercentTax {
  readonly rate: TaxRateData;
  readonly percent: Dec;
}

interface PerUnitTax {
  readonly rate: TaxRateData;
  readonly amountPerUnit: Dec;
  readonly units: Dec;
  readonly amount: Dec;
}

/**
 * Calcula los impuestos de una línea de venta.
 * Reglas: docs/specs/motor-impuestos.md §4.
 */
export function calculateLine(input: TaxLineInput): TaxLineResult {
  const quantity = parseDecimal(input.quantity, 'quantity', SCALE.quantity);
  const unitPrice = parseDecimal(input.unitPrice, 'unitPrice', SCALE.money);
  const discount = parseDecimal(input.discount ?? '0', 'discount', SCALE.money);

  if (quantity.lte(ZERO)) {
    throw new TaxEngineError('INVALID_AMOUNT', 'quantity debe ser mayor que 0');
  }
  if (unitPrice.isNegative() || discount.isNegative()) {
    throw new TaxEngineError(
      'INVALID_AMOUNT',
      'unitPrice y discount no pueden ser negativos',
    );
  }

  const gross = round2(quantity.times(unitPrice));
  if (discount.gt(gross)) {
    throw new TaxEngineError(
      'DISCOUNT_EXCEEDS_GROSS',
      `El descuento (${formatMoney(discount)}) supera el bruto (${formatMoney(gross)})`,
    );
  }
  const net = gross.minus(discount);

  assertNoDuplicateTaxes(input.taxes);
  const percentTaxes: PercentTax[] = [];
  const perUnitTaxes: PerUnitTax[] = [];
  for (const applied of input.taxes) {
    if (applied.rate.kind === 'WITHHOLDING') {
      // Las retenciones no se suman al total; llegan en la fase 2 (spec §1).
      throw new TaxEngineError(
        'INVALID_RATE',
        `La tarifa ${applied.rate.id} es una retención; el motor aún no las soporta`,
      );
    }
    if (applied.rate.calculation === 'PERCENT') {
      percentTaxes.push({
        rate: applied.rate,
        percent: percentOf(applied.rate),
      });
    } else {
      perUnitTaxes.push(perUnitTax(applied, quantity));
    }
  }

  const perUnitTotal = sum(perUnitTaxes.map((t) => t.amount));
  const percentSum = sum(percentTaxes.map((t) => t.percent));

  let base: Dec;
  let percentAmounts: Dec[];
  if (input.priceIncludesTax) {
    // Regla 3: el precio cobrado no cambia; los centavos se ajustan en la base.
    const rest = net.minus(perUnitTotal);
    if (rest.isNegative()) {
      throw new TaxEngineError(
        'PER_UNIT_EXCEEDS_PRICE',
        `Los impuestos por unidad (${formatMoney(perUnitTotal)}) superan el precio (${formatMoney(net)})`,
      );
    }
    const estimatedBase = round2(rest.div(ONE.plus(percentSum.div(HUNDRED))));
    percentAmounts = percentTaxes.map((t) =>
      round2(estimatedBase.times(t.percent).div(HUNDRED)),
    );
    base = rest.minus(sum(percentAmounts));
  } else {
    // Regla 4: la base es el neto y los impuestos se suman.
    base = net;
    percentAmounts = percentTaxes.map((t) =>
      round2(base.times(t.percent).div(HUNDRED)),
    );
  }

  // Desglose en el orden en que llegaron las tarifas.
  const percentResults: LineTaxResult[] = percentTaxes.map((t, i) => ({
    ...rateCopy(t.rate),
    rate: formatRate(t.percent),
    amountPerUnit: null,
    base: formatMoney(base),
    taxableUnits: null,
    amount: formatMoney(percentAmounts[i]),
  }));
  const perUnitResults: LineTaxResult[] = perUnitTaxes.map((t) => ({
    ...rateCopy(t.rate),
    rate: null,
    amountPerUnit: formatRate(t.amountPerUnit),
    base: formatMoney(t.units), // compatibilidad; el valor exacto va en taxableUnits
    taxableUnits: formatQuantity(t.units),
    amount: formatMoney(t.amount),
  }));
  const byRateId = [...percentResults, ...perUnitResults];
  const taxes = input.taxes.flatMap((a) =>
    byRateId.filter((r) => r.rateId === a.rate.id),
  );

  const taxTotal = sum(percentAmounts).plus(perUnitTotal);
  return {
    gross: formatMoney(gross),
    discount: formatMoney(discount),
    base: formatMoney(base),
    taxes,
    taxTotal: formatMoney(taxTotal),
    total: formatMoney(base.plus(taxTotal)),
  };
}

function percentOf(rate: TaxRateData): Dec {
  if (rate.rate == null) {
    throw new TaxEngineError(
      'INVALID_RATE',
      `La tarifa ${rate.id} es PERCENT y no tiene rate`,
    );
  }
  const percent = parseDecimal(
    rate.rate,
    `rate de ${rate.id}`,
    SCALE.rate,
    'INVALID_RATE',
  );
  if (percent.isNegative()) {
    throw new TaxEngineError(
      'INVALID_RATE',
      `La tarifa ${rate.id} es negativa`,
    );
  }
  return percent;
}

function perUnitTax(applied: AppliedTax, quantity: Dec): PerUnitTax {
  const { rate } = applied;
  if (rate.amountPerUnit == null) {
    throw new TaxEngineError(
      'INVALID_RATE',
      `La tarifa ${rate.id} es PER_UNIT y no tiene amountPerUnit`,
    );
  }
  const amountPerUnit = parseDecimal(
    rate.amountPerUnit,
    `amountPerUnit de ${rate.id}`,
    SCALE.rate,
    'INVALID_RATE',
  );
  const unitsPerItem = parseDecimal(
    applied.unitsPerItem ?? '1',
    `unitsPerItem de ${rate.id}`,
    SCALE.quantity,
    'INVALID_RATE',
  );
  if (amountPerUnit.isNegative() || unitsPerItem.lte(ZERO)) {
    throw new TaxEngineError(
      'INVALID_RATE',
      `La tarifa ${rate.id} tiene amountPerUnit negativo o unitsPerItem ≤ 0`,
    );
  }
  // Las unidades se guardan a 4 decimales (`taxableUnits`); el valor se calcula
  // con esas mismas unidades para que `taxableUnits × amountPerUnit` lo reproduzca.
  const units = round4(unitsPerItem.times(quantity));
  return {
    rate,
    amountPerUnit,
    units,
    amount: round2(amountPerUnit.times(units)),
  };
}

function assertNoDuplicateTaxes(taxes: readonly AppliedTax[]): void {
  const seen = new Set<string>();
  for (const { rate } of taxes) {
    if (seen.has(rate.taxId)) {
      throw new TaxEngineError(
        'DUPLICATE_TAX',
        `El impuesto ${rate.taxCode} aparece dos veces en la misma línea`,
      );
    }
    seen.add(rate.taxId);
  }
}

function rateCopy(rate: TaxRateData) {
  return {
    taxId: rate.taxId,
    taxCode: rate.taxCode,
    kind: rate.kind,
    rateId: rate.id,
    calculation: rate.calculation,
  };
}
