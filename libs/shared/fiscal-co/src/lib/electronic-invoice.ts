/**
 * XML UBL 2.1 de la factura electrónica de venta (`Invoice`, tipo 01). Anexo
 * Técnico de factura electrónica de venta v1.9, §6.1, §8.2, §11.2 y §11.7.
 * Diseño, alcance y ambigüedades del anexo: `docs/specs/fiscal.md` §6.
 *
 * Función pura, igual que `buildPosTicket`: calcula lo que no puede
 * contradecirse (CUFE, QR, huella, IDs de línea, fecha y hora), valida el resto
 * y sale sin firmar. La firma va en el último `UBLExtension`.
 */
import { toColombiaIssueDateTime } from './colombia-time';
import { environmentCode, FINAL_CONSUMER_ID } from './cude';
import {
  computeCufe,
  CUFE_SCHEME_NAME,
  INVOICE_BUYER_ID_PATTERN,
} from './cufe';
import {
  CURRENCY,
  INVOICE_BUYER_ID_TYPES,
  INVOICE_CUSTOMIZATION_ID,
  INVOICE_FOREIGN_ID_TYPES,
  INVOICE_PROFILE_ID,
  INVOICE_TAX_LEVEL_CODES,
  INVOICE_TYPE_CODE,
  NAMESPACES,
  UBL_VERSION,
} from './dian-codes';
import { dianQrUrl } from './dian-qr';
import type {
  ElectronicInvoiceDocument,
  InvoiceBuyer,
} from './electronic-invoice-types';
import { FiscalError } from './fiscal-error';
import { FiscalSecret } from './fiscal-secret';
import { posTicketQrText } from './pos-qr-text';
import { checkAmounts, code, text } from './pos-ticket-validation';
import {
  buyerTaxLevel,
  type CheckedBuyer,
  checkedBuyer,
  checkNumbering,
  checkReferencePrice,
  customerParty,
  dianExtensions,
  invoiceControl,
  invoiceLine,
  legalMonetaryTotal,
  NIT,
  paymentMeans,
  supplierParty,
  taxTotal,
  ublExtension,
} from './pos-ubl-parts';
import { computeSoftwareSecurityCode } from './software-security-code';
import { el, serializeXml } from './xml-writer';

export interface ElectronicInvoiceSecrets {
  /** PIN del software: huella `SoftwareSecurityCode`. */
  readonly softwarePin: FiscalSecret;
  /** Clave técnica del rango de numeración: CUFE. Cambia con cada rango. */
  readonly technicalKey: FiscalSecret;
}

export interface ElectronicInvoice {
  /** XML sin firmar, compacto, UTF-8. */
  readonly xml: string;
  readonly cufe: string;
  /** Contenido del QR impreso (§11.7). */
  readonly qrText: string;
}

export function buildElectronicInvoice(
  doc: ElectronicInvoiceDocument,
  secrets: ElectronicInvoiceSecrets,
): ElectronicInvoice {
  if (typeof doc !== 'object' || doc === null) {
    throw new FiscalError('INVALID_TEXT', 'Falta el documento');
  }
  const environment = doc.environment;
  const environmentId = environmentCode(environment);
  const { issueDate, issueTime } = toColombiaIssueDateTime(doc.issuedAt);
  const numbering = checkNumbering(doc.numbering, doc.number, issueDate);
  const { documentNumber } = numbering;
  const issuerNit = code(doc.issuer?.nit, 'issuer.nit', NIT, {
    personal: true,
  });
  // FAJ71.
  requireEmail(doc.issuer.email, 'issuer.email');
  const buyer = doc.buyer == null ? undefined : checkInvoiceBuyer(doc.buyer);
  const buyerId = buyer?.id ?? FINAL_CONSUMER_ID;
  checkInvoiceSecrets(secrets);
  if (doc.notes != null && !Array.isArray(doc.notes)) {
    throw new FiscalError('INVALID_TEXT', 'notes: debe ser una lista');
  }

  const { lines, taxes, totals, ...taxAmounts } = checkAmounts(doc);
  const referencePrices = doc.lines.map((line, i) =>
    checkReferencePrice(line, lines[i], `lines[${i}].referencePrice`),
  );

  const cufe = computeCufe(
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
    secrets.technicalKey,
  );
  const qrUrl = dianQrUrl(cufe, environment);
  const securityCode = computeSoftwareSecurityCode(
    { softwareId: doc.software?.softwareId, documentNumber },
    secrets.softwarePin,
  );

  // El orden es el de la secuencia de Invoice en el XSD de UBL 2.1.
  const xml = serializeXml(
    el('Invoice', NAMESPACES, [
      el('ext:UBLExtensions', null, [
        ublExtension(
          dianExtensions(
            doc.software,
            securityCode,
            qrUrl,
            invoiceControl(numbering),
          ),
        ),
        // Para la firma del proveedor (ds:Signature).
        ublExtension(null),
      ]),
      el('cbc:UBLVersionID', null, UBL_VERSION),
      el('cbc:CustomizationID', null, INVOICE_CUSTOMIZATION_ID),
      el('cbc:ProfileID', null, INVOICE_PROFILE_ID),
      el('cbc:ProfileExecutionID', null, environmentId),
      el('cbc:ID', null, documentNumber),
      el(
        'cbc:UUID',
        { schemeID: environmentId, schemeName: CUFE_SCHEME_NAME },
        cufe,
      ),
      el('cbc:IssueDate', null, issueDate),
      el('cbc:IssueTime', null, issueTime),
      el('cbc:InvoiceTypeCode', null, INVOICE_TYPE_CODE),
      ...(doc.notes ?? []).map((note, i) =>
        el('cbc:Note', null, text(note, `notes[${i}]`, 500)),
      ),
      el('cbc:DocumentCurrencyCode', null, CURRENCY),
      el('cbc:LineCountNumeric', null, String(lines.length)),
      supplierParty(
        doc.issuer,
        issuerNit,
        numbering.prefix,
        INVOICE_TAX_LEVEL_CODES,
      ),
      customerParty(buyer, {
        taxLevel: buyerTaxLevel(doc.buyer, INVOICE_TAX_LEVEL_CODES),
        fiscalAddress: doc.buyer?.fiscalAddress,
        legalEntity: true,
      }),
      ...paymentMeans(doc.payments),
      ...taxes.map(taxTotal),
      legalMonetaryTotal(totals),
      ...lines.map((line, i) =>
        invoiceLine(line, i, {
          referencePrice: referencePrices[i],
          omitUnits: true,
        }),
      ),
    ]),
  );

  const qrText = posTicketQrText(
    {
      documentNumber,
      issueDate,
      issueTime,
      issuerNit,
      buyerId,
      lineExtensionAmount: totals.lineExtension.text,
      ivaAmount: taxAmounts.iva,
      otherTaxesAmount: taxAmounts.others,
      payableAmount: totals.payable.text,
      cude: cufe,
      qrUrl,
    },
    'CUFE',
  );

  return { xml, cufe, qrText };
}

// --- Validación de las partes ------------------------------------------------

function checkInvoiceSecrets(secrets: ElectronicInvoiceSecrets): void {
  if (
    !(secrets?.softwarePin instanceof FiscalSecret) ||
    !(secrets.technicalKey instanceof FiscalSecret) ||
    secrets.softwarePin.kind !== 'softwarePin' ||
    secrets.technicalKey.kind !== 'technicalKey'
  ) {
    throw new FiscalError(
      'INVALID_SOFTWARE_CREDENTIAL',
      'Faltan los secretos (softwarePin y technicalKey) o están cruzados',
    );
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** El mensaje no repite el correo: es un dato personal. */
function requireEmail(value: unknown, field: string): void {
  if (typeof value !== 'string' || !EMAIL.test(value)) {
    throw new FiscalError(
      'INVALID_TEXT',
      `${field}: la factura necesita un correo electrónico válido (FAJ71, FAK55)`,
    );
  }
}

// FAK21: sin ceros a la izquierda.
const NATIONAL_ID = /^[1-9]\d{2,14}$/;

function checkInvoiceBuyer(buyer: InvoiceBuyer): CheckedBuyer {
  const isForeign = INVOICE_FOREIGN_ID_TYPES.includes(buyer.idType);
  const id: unknown = buyer.id;
  if (
    typeof id !== 'string' ||
    !(isForeign ? INVOICE_BUYER_ID_PATTERN : NATIONAL_ID).test(id)
  ) {
    throw new FiscalError(
      'INVALID_IDENTIFICATION',
      isForeign
        ? 'buyer.id: letras y dígitos (3 a 20), sin espacios, puntos ni guiones'
        : 'buyer.id: solo dígitos (3 a 15), sin ceros a la izquierda, puntos, guiones ni dígito de verificación',
    );
  }
  requireEmail(buyer.email, 'buyer.email');
  return checkedBuyer(buyer, id, INVOICE_BUYER_ID_TYPES);
}
