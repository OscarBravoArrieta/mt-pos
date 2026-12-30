/**
 * Textos del papel, en español de Colombia. No usan `$localize`: el tiquete se
 * arma donde está la base (en el escritorio, el proceso principal), sin
 * Angular. Excepción a la convención de i18n, solo para lo impreso
 * (docs/specs/hardware.md §7).
 */
export interface ReceiptTexts {
  readonly testTitle: string;
  readonly testNotice: string;
  readonly copyMark: string;
  readonly copyPrintedAt: (at: string) => string;
  readonly nit: (nit: string) => string;
  readonly number: (value: string) => string;
  readonly date: (value: string) => string;
  readonly cashier: (name: string) => string;
  /** Precio unitario que no incluye los impuestos de la línea. */
  readonly plusTax: (price: string) => string;
  readonly subtotal: string;
  readonly total: string;
  readonly totalValue: (value: string) => string;
  readonly percent: (rate: string) => string;
  /** Impuesto por unidad, p. ej. el de las bolsas. */
  readonly perUnit: (amount: string) => string;
  readonly unnamedPayment: string;
  readonly tendered: string;
  readonly change: string;
  readonly am: string;
  readonly pm: string;
}

export const RECEIPT_TEXTS_ES_CO: ReceiptTexts = {
  testTitle: 'TIQUETE DE PRUEBA',
  testNotice: 'Sin validez ante la DIAN',
  copyMark: '*** COPIA ***',
  copyPrintedAt: (at) => `Impresa: ${at}`,
  nit: (nit) => `NIT ${nit}`,
  number: (value) => `Número: ${value}`,
  date: (value) => `Fecha: ${value}`,
  cashier: (name) => `Cajero: ${name}`,
  plusTax: (price) => `${price} + imp.`,
  subtotal: 'Subtotal sin impuestos',
  total: 'TOTAL',
  totalValue: (value) => `$ ${value}`,
  percent: (rate) => `${rate} %`,
  perUnit: (amount) => `$ ${amount} c/u`,
  unnamedPayment: 'Pago',
  tendered: 'Recibido',
  change: 'Cambio',
  am: 'a. m.',
  pm: 'p. m.',
};
