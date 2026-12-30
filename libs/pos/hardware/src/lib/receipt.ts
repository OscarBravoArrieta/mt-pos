/**
 * Plantilla del tiquete. Recibe todo ya formateado (dinero, fechas, etiquetas):
 * los textos visibles salen del i18n de la app y los montos del motor de
 * impuestos, no de aquí. Esta función solo decide la disposición y los bytes.
 */
import { EscPosBuilder } from './escpos';
import { columns, separator, wrap } from './layout';
import type { PrinterProfile } from './printer-profile';

export interface ReceiptLine {
  readonly description: string;
  /** Cantidad formateada, p. ej. "2" o "0,750 kg". */
  readonly quantity: string;
  readonly unitPrice: string;
  readonly total: string;
}

export interface ReceiptAmount {
  readonly label: string;
  readonly value: string;
  /** Doble altura (el total a pagar). */
  readonly emphasis?: boolean;
}

export interface ReceiptDocument {
  /** Avisos arriba y abajo del todo, p. ej. la marca de una copia. */
  readonly marks?: readonly string[];
  /** Nombre del comercio, NIT, dirección, teléfono... (centrado). */
  readonly header: readonly string[];
  /** Título del documento, p. ej. el nombre del documento equivalente POS. */
  readonly title: string;
  /** Número, fecha, cajero... (una línea cada uno). */
  readonly details: readonly string[];
  readonly lines: readonly ReceiptLine[];
  readonly totals: readonly ReceiptAmount[];
  readonly payments: readonly ReceiptAmount[];
  /** CUDE, resolución DIAN, proveedor tecnológico... (centrado). */
  readonly footer: readonly string[];
  /** Contenido del QR fiscal (ASCII). */
  readonly qr?: string;
}

/**
 * El tiquete no lleva el pulso del cajón: va a la cola de impresión, que
 * reintenta. El cajón se abre aparte, una sola vez, con `drawerPulseBytes`.
 */
export function renderReceipt(
  doc: ReceiptDocument,
  profile: PrinterProfile,
): Uint8Array {
  const width = profile.charsPerLine;
  const out = new EscPosBuilder(profile).init();

  const marks = (doc.marks ?? []).flatMap((text) => wrap(text, width));
  out.align('center').bold(true);
  marks.forEach((l) => out.line(l));
  for (const text of doc.header) wrap(text, width).forEach((l) => out.line(l));
  out.bold(false);
  wrap(doc.title, width).forEach((l) => out.line(l));
  out.align('left');
  for (const text of doc.details) wrap(text, width).forEach((l) => out.line(l));
  out.line(separator(width));

  for (const item of doc.lines) {
    wrap(item.description, width).forEach((l) => out.line(l));
    columns(
      `  ${item.quantity} x ${item.unitPrice}`,
      item.total,
      width,
    ).forEach((l) => out.line(l));
  }
  out.line(separator(width));

  for (const amount of doc.totals) {
    if (amount.emphasis) {
      // Doble alto (no doble ancho): conserva los caracteres por línea.
      out.bold(true).size(1, 2);
      columns(amount.label, amount.value, width).forEach((l) => out.line(l));
      out.size(1, 1).bold(false);
    } else {
      columns(amount.label, amount.value, width).forEach((l) => out.line(l));
    }
  }
  if (doc.payments.length) {
    out.line(separator(width));
    for (const payment of doc.payments) {
      columns(payment.label, payment.value, width).forEach((l) => out.line(l));
    }
  }

  out.line(separator(width)).align('center');
  for (const text of doc.footer) wrap(text, width).forEach((l) => out.line(l));
  if (doc.qr) {
    // Módulo más chico en 58 mm para que un QR largo quepa en el ancho.
    out.qr(doc.qr, { moduleSize: profile.paperWidthMm === 58 ? 4 : 6 }).line();
  }
  out.bold(true);
  marks.forEach((l) => out.line(l));
  out.bold(false).align('left').feed(2);
  return out.cut().build();
}
