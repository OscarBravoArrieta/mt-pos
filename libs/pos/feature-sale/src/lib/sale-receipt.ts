/**
 * Tiquete de una venta ya cerrada (docs/specs/hardware.md §7). Todo sale de lo
 * guardado con la venta, nunca del carrito ni del catálogo de hoy: una copia
 * dice lo mismo que el original.
 */
import { Decimal } from 'decimal.js';
import type { LocalTransaction } from '@mt-pos/pos-sync';
import type { ReceiptAmount, ReceiptDocument } from '@mt-pos/pos-hardware';
import type { ReceiptTexts } from './receipt-texts';

const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const COLOMBIA_OFFSET_MS = 5 * 60 * 60 * 1000;

/** `1234567.5` → `1.234.567,5`. No redondea. */
function formatDecimal(value: Decimal, decimals?: number): string {
  const [whole, fraction] = value.toFixed(decimals).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, '.');
  return fraction ? `${grouped},${fraction}` : grouped;
}

/**
 * Formato de los valores de un bloque: con centavos en todos si alguno los
 * tiene, para que la columna se pueda sumar a simple vista.
 */
function moneyFormat(values: readonly string[]): (value: string) => string {
  const cents = values.some((v) => !new Money(v).isInteger());
  return (value) => formatDecimal(new Money(value), cents ? 2 : 0);
}

/** `30/12/2026 10:24 a. m.`, hora de Colombia sin importar la del equipo. */
export function formatColombiaTime(at: Date, texts: ReceiptTexts): string {
  const [date, time] = new Date(at.getTime() - COLOMBIA_OFFSET_MS)
    .toISOString()
    .split('T');
  const [year, month, day] = date.split('-');
  const hour = Number(time.slice(0, 2));
  const half = hour < 12 ? texts.am : texts.pm;
  return `${day}/${month}/${year} ${hour % 12 || 12}:${time.slice(3, 5)} ${half}`;
}

export interface SaleReceipt {
  /** Prefijo y consecutivo, p. ej. `CJ127`. */
  readonly documentNumber: string;
  readonly document: ReceiptDocument;
}

/** `null` si la venta no está en esta caja. */
export async function loadSaleReceipt(
  tx: LocalTransaction,
  saleId: string,
  options: {
    readonly texts: ReceiptTexts;
    /** Hora de la copia; `null` si es el original. */
    readonly copyAt: Date | null;
  },
): Promise<SaleReceipt | null> {
  const { texts, copyAt } = options;
  const [sale] = await tx.query<{
    subtotal: string;
    total: string;
    number: string;
    occurred_at: string;
    legal_name: string | null;
    trade_name: string | null;
    nit: string | null;
    nit_dv: string | null;
    branch_name: string | null;
    branch_address: string | null;
    branch_phone: string | null;
    cashier_name: string | null;
  }>(
    `SELECT s.subtotal, s.total, s.document_prefix || s.document_number AS number,
            s.occurred_at, r.legal_name, r.trade_name, r.nit, r.nit_dv,
            r.branch_name, r.branch_address, r.branch_phone, r.cashier_name
       FROM sale s LEFT JOIN sale_receipt r ON r.sale_id = s.id
      WHERE s.id = ?`,
    [saleId],
  );
  if (!sale) return null;
  const lines = await tx.query<{
    description: string;
    quantity: string;
    unit_price: string;
    tax_total: string;
    total: string;
    price_includes_tax: number | null;
  }>(
    `SELECT description, quantity, unit_price, tax_total, total, price_includes_tax
       FROM sale_line WHERE sale_id = ? ORDER BY line_number`,
    [saleId],
  );
  const taxes = await tx.query<TaxRow>(
    `SELECT t.tax_id, t.tax_code, t.tax_name, t.rate, t.amount_per_unit, t.amount
       FROM sale_line_tax t JOIN sale_line l ON l.id = t.sale_line_id
      WHERE l.sale_id = ? ORDER BY t.tax_code, l.line_number, t.id`,
    [saleId],
  );
  const payments = await tx.query<{
    amount: string;
    tendered: string | null;
    change: string | null;
    method_name: string | null;
    method_allows_change: number | null;
  }>(
    `SELECT amount, tendered, change, method_name, method_allows_change
       FROM sale_payment WHERE sale_id = ? ORDER BY id`,
    [saleId],
  );

  const lineMoney = moneyFormat(lines.flatMap((l) => [l.unit_price, l.total]));
  const taxGroups = groupTaxes(taxes, texts);
  const totalMoney = moneyFormat([
    sale.subtotal,
    sale.total,
    ...taxGroups.map((t) => t.amount),
  ]);
  const paymentMoney = moneyFormat(
    payments.flatMap((p) => [p.amount, p.tendered ?? '0', p.change ?? '0']),
  );
  const present = (values: readonly (string | null)[]) =>
    values.filter((v): v is string => !!v?.trim());

  return {
    documentNumber: sale.number,
    document: {
      marks: copyAt
        ? [
            texts.copyMark,
            texts.copyPrintedAt(formatColombiaTime(copyAt, texts)),
          ]
        : [],
      header: present([
        sale.trade_name,
        sale.legal_name === sale.trade_name ? null : sale.legal_name,
        sale.nit && texts.nit(formatNit(sale.nit, sale.nit_dv)),
        sale.branch_name,
        sale.branch_address,
        sale.branch_phone,
      ]),
      // Toda venta es de prueba mientras no guarde un CUDE real: ni el
      // provisional ni un QR salen al papel.
      title: `${texts.testTitle} - ${texts.testNotice}`,
      details: present([
        texts.number(sale.number),
        texts.date(formatColombiaTime(new Date(sale.occurred_at), texts)),
        sale.cashier_name && texts.cashier(sale.cashier_name),
      ]),
      lines: lines.map((l) => {
        const price = lineMoney(l.unit_price);
        const plusTax =
          l.price_includes_tax === 0 && !new Money(l.tax_total).isZero();
        return {
          description: l.description,
          quantity: formatDecimal(new Money(l.quantity)),
          unitPrice: plusTax ? texts.plusTax(price) : price,
          total: lineMoney(l.total),
        };
      }),
      totals: [
        { label: texts.subtotal, value: totalMoney(sale.subtotal) },
        ...taxGroups.map((t) => ({
          label: t.label,
          value: totalMoney(t.amount),
        })),
        {
          label: texts.total,
          value: texts.totalValue(totalMoney(sale.total)),
          emphasis: true,
        },
      ],
      payments: payments.flatMap((p): ReceiptAmount[] => [
        {
          label: p.method_name ?? texts.unnamedPayment,
          value: paymentMoney(p.amount),
        },
        ...(p.method_allows_change === 1 && p.tendered !== null
          ? [
              { label: texts.tendered, value: paymentMoney(p.tendered) },
              { label: texts.change, value: paymentMoney(p.change ?? '0') },
            ]
          : []),
      ]),
      footer: [texts.testTitle, texts.testNotice],
    },
  };
}

interface TaxRow extends Record<string, string | null> {
  tax_id: string;
  tax_code: string;
  tax_name: string | null;
  rate: string | null;
  amount_per_unit: string | null;
  amount: string;
}

/**
 * Un renglón por impuesto y tarifa. El nombre de la tarifa es texto libre: si
 * falta o se repite entre dos tarifas, se agrega la tarifa guardada.
 */
function groupTaxes(
  rows: readonly TaxRow[],
  texts: ReceiptTexts,
): { label: string; amount: string }[] {
  const groups = new Map<string, { row: TaxRow; amount: Decimal }>();
  for (const row of rows) {
    const key = [row.tax_id, row.rate, row.amount_per_unit].join('|');
    const group = groups.get(key);
    if (group) {
      group.amount = group.amount.plus(row.amount);
    } else {
      groups.set(key, {
        row,
        amount: new Money(row.amount),
      });
    }
  }
  const names = [...groups.values()].map((g) => g.row.tax_name?.trim());
  return [...groups.values()].map(({ row, amount }, i) => {
    const name = names[i];
    const unique = names.indexOf(name) === names.lastIndexOf(name);
    const rate = row.rate
      ? texts.percent(formatDecimal(new Money(row.rate)))
      : row.amount_per_unit
        ? texts.perUnit(formatDecimal(new Money(row.amount_per_unit)))
        : '';
    return {
      label: name && unique ? name : `${name || row.tax_code} ${rate}`.trim(),
      amount: amount.toFixed(2),
    };
  });
}

function formatNit(nit: string, dv: string | null): string {
  const number = /^\d+$/.test(nit) ? formatDecimal(new Money(nit)) : nit;
  return dv ? `${number}-${dv}` : number;
}
