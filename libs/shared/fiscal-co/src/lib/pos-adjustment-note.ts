/**
 * XML UBL 2.1 de la nota de ajuste de tipo crédito al tiquete POS
 * (`CreditNote`, tipo 94). Anexo Técnico de documento equivalente electrónico
 * v1.0, §8.12.1, §10.12.1, §14.1.5 y §14.1.6. Diseño, alcance y ambigüedades
 * del anexo: `docs/specs/fiscal.md`.
 *
 * Es la forma de corregir o anular un tiquete ya emitido (regla 2: los
 * documentos fiscales no se editan). Función pura, igual que `buildPosTicket`:
 * calcula lo que no puede contradecirse y valida el resto.
 */
import { toColombiaIssueDateTime } from './colombia-time';
import {
  computeCude,
  CUDE_SCHEME_NAME,
  environmentCode,
  FINAL_CONSUMER_ID,
  validateDocumentNumber,
} from './cude';
import {
  CORRECTION_CODES,
  CREDIT_NOTE_NAMESPACES,
  CURRENCY,
  NOTE_CUSTOMIZATION_ID,
  NOTE_PROFILE_ID,
  NOTE_TYPE_CODE,
  POS_INVOICE_TYPE_CODE,
  UBL_VERSION,
} from './dian-codes';
import { dianQrUrl } from './dian-qr';
import { FiscalError } from './fiscal-error';
import type {
  PosAdjustmentNoteDocument,
  PosOriginalTicket,
} from './pos-adjustment-note-types';
import { posTicketQrText } from './pos-qr-text';
import {
  checkAmounts,
  type CheckedLine,
  code,
  type Dec,
  text,
} from './pos-ticket-validation';
import {
  amount,
  buyerTaxLevel,
  checkBuyer,
  checkReferencePrice,
  checkSecrets,
  COUNTER,
  customerParty,
  dianExtensions,
  legalMonetaryTotal,
  lineDiscount,
  lineItem,
  lineTaxTotal,
  linePrice,
  NIT,
  paymentMeans,
  type PosDocumentSecrets,
  PREFIX,
  pricingReference,
  supplierParty,
  taxLevelCode,
  taxTotal,
  ublExtension,
} from './pos-ubl-parts';
import { computeSoftwareSecurityCode } from './software-security-code';
import { el, serializeXml, type XmlElement } from './xml-writer';

export interface PosAdjustmentNote {
  /** XML sin firmar, compacto, UTF-8. */
  readonly xml: string;
  /** CUDE de la nota, no el del tiquete. */
  readonly cude: string;
  /** Contenido del QR impreso (§14.3). */
  readonly qrText: string;
}

export function buildPosAdjustmentNote(
  doc: PosAdjustmentNoteDocument,
  secrets: PosDocumentSecrets,
): PosAdjustmentNote {
  if (typeof doc !== 'object' || doc === null) {
    throw new FiscalError('INVALID_TEXT', 'Falta el documento');
  }
  const environment = doc.environment;
  environmentCode(environment); // valida el ambiente antes de usarlo
  const { issueDate, issueTime } = toColombiaIssueDateTime(doc.issuedAt);
  const prefix = code(doc.prefix, 'prefix', PREFIX);
  const documentNumber = validateDocumentNumber(
    prefix +
      code(doc.number, 'number', COUNTER(16), { error: 'INVALID_NUMBERING' }),
  );
  const original = checkOriginal(doc.original, issueDate);
  const issuerNit = code(doc.issuer?.nit, 'issuer.nit', NIT, {
    personal: true,
  });
  const buyer = doc.buyer == null ? undefined : checkBuyer(doc.buyer);
  const buyerId = buyer?.id ?? FINAL_CONSUMER_ID;
  checkSecrets(secrets);
  if (doc.notes != null && !Array.isArray(doc.notes)) {
    throw new FiscalError('INVALID_TEXT', 'notes: debe ser una lista');
  }

  const { lines, taxes, totals, ...taxAmounts } = checkAmounts(doc);
  const referencePrices = doc.lines.map((line, i) =>
    checkReferencePrice(line, lines[i], `lines[${i}].referencePrice`),
  );

  const cude = computeCude(
    {
      documentNumber,
      issueDate,
      issueTime,
      lineExtensionAmount: totals.lineExtension.text,
      // ICA (03) no está soportado en esta versión: siempre 0.00.
      taxes: { iva: taxAmounts.iva, inc: taxAmounts.inc, ica: '0.00' },
      payableAmount: totals.payable.text,
      issuerNit,
      buyerId,
      environment,
    },
    secrets.cudeKey,
  );
  // NAAB36: la URL lleva el CUDE del documento referenciado (el tiquete), no
  // el de la nota. Ver docs/specs/fiscal.md, «Ambigüedades del anexo».
  const qrUrl = dianQrUrl(original.cude, environment);
  const securityCode = computeSoftwareSecurityCode(
    { softwareId: doc.software?.softwareId, documentNumber },
    secrets.softwarePin,
  );

  // El orden es el de la secuencia de CreditNote en el XSD de UBL 2.1.
  const xml = serializeXml(
    el('CreditNote', CREDIT_NOTE_NAMESPACES, [
      el('ext:UBLExtensions', null, [
        ublExtension(dianExtensions(doc.software, securityCode, qrUrl)),
        // Para la firma del proveedor (ds:Signature).
        ublExtension(null),
      ]),
      el('cbc:UBLVersionID', null, UBL_VERSION),
      el('cbc:CustomizationID', null, NOTE_CUSTOMIZATION_ID),
      el('cbc:ProfileID', null, NOTE_PROFILE_ID),
      el('cbc:ProfileExecutionID', null, environmentCode(environment)),
      el('cbc:ID', null, documentNumber),
      el(
        'cbc:UUID',
        {
          schemeID: environmentCode(environment),
          schemeName: CUDE_SCHEME_NAME,
        },
        cude,
      ),
      el('cbc:IssueDate', null, issueDate),
      el('cbc:IssueTime', null, issueTime),
      el('cbc:CreditNoteTypeCode', null, NOTE_TYPE_CODE),
      ...(doc.notes ?? []).map((note, i) =>
        el('cbc:Note', null, text(note, `notes[${i}]`, 5000, 15)),
      ),
      el('cbc:DocumentCurrencyCode', null, CURRENCY),
      el('cbc:LineCountNumeric', null, String(lines.length)),
      el('cac:DiscrepancyResponse', null, [
        el(
          'cbc:ResponseCode',
          null,
          code(doc.correction?.code, 'correction.code', CORRECTION_CODES),
        ),
        el(
          'cbc:Description',
          null,
          text(doc.correction.description, 'correction.description', 5000, 20),
        ),
      ]),
      el('cac:BillingReference', null, [
        el('cac:InvoiceDocumentReference', null, [
          el('cbc:ID', null, original.documentNumber),
          el('cbc:UUID', { schemeName: CUDE_SCHEME_NAME }, original.cude),
          el('cbc:IssueDate', null, original.issueDate),
          el('cbc:DocumentTypeCode', null, POS_INVOICE_TYPE_CODE),
        ]),
      ]),
      supplierParty(doc.issuer, issuerNit, prefix),
      customerParty(buyer, {
        // NAAK26: con NIT no se supone nada; se exige.
        taxLevel:
          buyerTaxLevel(doc.buyer) ??
          taxLevelCode(doc.buyer?.taxLevelCodes, 'buyer.taxLevelCodes'),
      }),
      ...paymentMeans(doc.payments),
      ...taxes.map(taxTotal),
      legalMonetaryTotal(totals),
      ...lines.map((line, i) => creditNoteLine(line, i, referencePrices[i])),
    ]),
  );

  const qrText = posTicketQrText({
    documentNumber,
    issueDate,
    issueTime,
    issuerNit,
    buyerId,
    lineExtensionAmount: totals.lineExtension.text,
    ivaAmount: taxAmounts.iva,
    otherTaxesAmount: taxAmounts.others,
    payableAmount: totals.payable.text,
    cude,
    qrUrl,
  });

  return { xml, cude, qrText };
}

function checkOriginal(
  original: PosOriginalTicket,
  noteIssueDate: string,
): { documentNumber: string; cude: string; issueDate: string } {
  if (typeof original !== 'object' || original === null) {
    throw new FiscalError(
      'INVALID_REFERENCE',
      'original: falta el tiquete que corrige la nota (NABG01)',
    );
  }
  const { issueDate } = toColombiaIssueDateTime(original.issuedAt);
  // NABG06. Se comparan fechas, no horas: el tiquete pudo salir de otra caja
  // con el reloj unos minutos adelantado.
  if (issueDate > noteIssueDate) {
    throw new FiscalError(
      'INVALID_REFERENCE',
      'original: el tiquete es posterior a la nota (NABG06)',
    );
  }
  return {
    documentNumber: validateDocumentNumber(original.documentNumber),
    // El formato lo valida dianQrUrl.
    cude: original.cude,
    issueDate,
  };
}

/**
 * En `CreditNoteLine`, a diferencia de `InvoiceLine`, el XSD pone los tributos
 * antes del descuento.
 */
function creditNoteLine(
  line: CheckedLine,
  index: number,
  referencePrice: Dec | undefined,
): XmlElement {
  return el('cac:CreditNoteLine', null, [
    el('cbc:ID', null, String(index + 1)),
    el('cbc:CreditedQuantity', { unitCode: line.unitCode }, line.quantity.text),
    amount('cbc:LineExtensionAmount', line.lineExtension.text),
    pricingReference(referencePrice),
    ...line.taxTotals.map(lineTaxTotal),
    lineDiscount(line),
    lineItem(line),
    linePrice(line),
  ]);
}
