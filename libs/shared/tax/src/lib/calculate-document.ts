import { calculateLine } from './calculate-line';
import {
  type Dec,
  TaxDecimal,
  ZERO,
  formatMoney,
  formatQuantity,
  sum,
} from './money';
import type {
  TaxDocumentResult,
  TaxLineInput,
  TaxLineResult,
  TaxSummaryEntry,
} from './types';

/**
 * Calcula un documento completo. Los totales son la suma de las líneas ya
 * redondeadas y nunca se recalculan (spec §4, regla 1).
 */
export function calculateDocument(
  lines: readonly TaxLineInput[],
): TaxDocumentResult {
  const results = lines.map(calculateLine);
  const total = (pick: (l: TaxLineResult) => string): string =>
    formatMoney(sum(results.map((l) => new TaxDecimal(pick(l)))));

  return {
    lines: results,
    gross: total((l) => l.gross),
    discount: total((l) => l.discount),
    base: total((l) => l.base),
    taxTotal: total((l) => l.taxTotal),
    total: total((l) => l.total),
    taxSummary: summarize(results),
  };
}

/**
 * Agrupa por impuesto y tarifa, en el orden en que aparecen. Dos versiones de
 * una tarifa con el mismo valor (IVA 19 % de 2025 y de 2026) quedan juntas.
 */
function summarize(lines: readonly TaxLineResult[]): TaxSummaryEntry[] {
  const groups = new Map<
    string,
    {
      entry: Omit<TaxSummaryEntry, 'base' | 'taxableUnits' | 'amount'>;
      base: Dec;
      units: Dec | null;
      amount: Dec;
    }
  >();

  for (const line of lines) {
    for (const tax of line.taxes) {
      const key = [
        tax.taxId,
        tax.calculation,
        tax.rate,
        tax.amountPerUnit,
      ].join('|');
      const group = groups.get(key) ?? {
        entry: {
          taxId: tax.taxId,
          taxCode: tax.taxCode,
          kind: tax.kind,
          calculation: tax.calculation,
          rate: tax.rate,
          amountPerUnit: tax.amountPerUnit,
        },
        base: ZERO,
        units: tax.taxableUnits == null ? null : ZERO,
        amount: ZERO,
      };
      group.base = group.base.plus(tax.base);
      if (group.units != null && tax.taxableUnits != null) {
        group.units = group.units.plus(tax.taxableUnits);
      }
      group.amount = group.amount.plus(tax.amount);
      groups.set(key, group);
    }
  }

  return [...groups.values()].map((g) => ({
    ...g.entry,
    base: formatMoney(g.base),
    taxableUnits: g.units == null ? null : formatQuantity(g.units),
    amount: formatMoney(g.amount),
  }));
}
