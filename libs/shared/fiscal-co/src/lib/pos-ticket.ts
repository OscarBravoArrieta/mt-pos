/**
 * XML UBL 2.1 del tiquete POS electrónico (documento equivalente, tipo 20).
 * Anexo Técnico de documento equivalente electrónico v1.0, §8.2, §14.1 y
 * §14.3. Diseño, alcance y ambigüedades del anexo: `docs/specs/fiscal.md`.
 *
 * Función pura: corre igual en la caja (sin red) y en el backend. Calcula lo
 * que no puede contradecirse (CUDE, QR, huella del software, IDs de línea y
 * fecha y hora) y valida el resto. El XML sale sin firmar: la firma
 * (`ds:Signature`) la pone el proveedor tecnológico en el último
 * `UBLExtension`, que va vacío.
 */
import { toColombiaIssueDateTime } from './colombia-time';
import {
  computeCude,
  environmentCode,
  FINAL_CONSUMER_ID,
  CUDE_SCHEME_NAME,
  validateDocumentNumber,
} from './cude';
import { dianQrUrl } from './dian-qr';
import {
  CURRENCY,
  NAMESPACES,
  POS_CUSTOMIZATION_ID,
  POS_INVOICE_TYPE_CODE,
  POS_PROFILE_ID,
  UBL_VERSION,
} from './dian-codes';
import { FiscalError } from './fiscal-error';
import { posTicketQrText } from './pos-qr-text';
import {
  checkAmounts,
  type CheckedLine,
  type CheckedTotals,
  code,
  optionalText,
  text,
} from './pos-ticket-validation';
import type { PosNumbering, PosTicketDocument } from './pos-ticket-types';
import {
  amount,
  checkBuyer,
  checkSecrets,
  COUNTER,
  customerParty,
  dianExtensions,
  legalMonetaryTotal,
  lineDiscount,
  lineItem,
  linePrice,
  NIT,
  paymentMeans,
  type PosDocumentSecrets,
  PREFIX,
  supplierParty,
  taxTotal,
  ublExtension,
} from './pos-ubl-parts';
import { computeSoftwareSecurityCode } from './software-security-code';
import { el, serializeXml, type XmlElement } from './xml-writer';

export type PosTicketSecrets = PosDocumentSecrets;

export interface PosTicket {
  /** XML sin firmar, compacto, UTF-8. */
  readonly xml: string;
  readonly cude: string;
  /** Contenido del QR impreso (§14.3). */
  readonly qrText: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const AUTHORIZATION_NUMBER = /^\d{1,14}$/;

export function buildPosTicket(
  doc: PosTicketDocument,
  secrets: PosTicketSecrets,
): PosTicket {
  if (typeof doc !== 'object' || doc === null) {
    throw new FiscalError('INVALID_TEXT', 'Falta el documento');
  }
  const environment = doc.environment;
  environmentCode(environment); // valida el ambiente antes de usarlo
  const { issueDate, issueTime } = toColombiaIssueDateTime(doc.issuedAt);
  const numbering = checkNumbering(doc.numbering, doc.number, issueDate);
  const issuerNit = code(doc.issuer?.nit, 'issuer.nit', NIT, {
    personal: true,
  });
  const buyer = doc.buyer == null ? undefined : checkBuyer(doc.buyer);
  checkSecrets(secrets);
  if (doc.notes != null && !Array.isArray(doc.notes)) {
    throw new FiscalError('INVALID_TEXT', 'notes: debe ser una lista');
  }

  const { lines, taxes, totals, ...taxAmounts } = checkAmounts(doc);
  const buyerId = buyer?.id ?? FINAL_CONSUMER_ID;

  const cude = computeCude(
    {
      documentNumber: numbering.documentNumber,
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
  const qrUrl = dianQrUrl(cude, environment);
  const securityCode = computeSoftwareSecurityCode(
    {
      softwareId: doc.software?.softwareId,
      documentNumber: numbering.documentNumber,
    },
    secrets.softwarePin,
  );

  const xml = serializeXml(
    el('Invoice', NAMESPACES, [
      extensions(doc, numbering, securityCode, qrUrl, totals),
      el('cbc:UBLVersionID', null, UBL_VERSION),
      el('cbc:CustomizationID', null, POS_CUSTOMIZATION_ID),
      el('cbc:ProfileID', null, POS_PROFILE_ID),
      el('cbc:ProfileExecutionID', null, environmentCode(environment)),
      el('cbc:ID', null, numbering.documentNumber),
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
      el('cbc:InvoiceTypeCode', null, POS_INVOICE_TYPE_CODE),
      ...(doc.notes ?? []).map((note, i) =>
        el('cbc:Note', null, text(note, `notes[${i}]`, 500)),
      ),
      el('cbc:DocumentCurrencyCode', null, CURRENCY),
      el('cbc:LineCountNumeric', null, String(lines.length)),
      supplierParty(doc.issuer, issuerNit, numbering.prefix),
      customerParty(buyer),
      ...paymentMeans(doc.payments),
      ...taxes.map(taxTotal),
      legalMonetaryTotal(totals),
      ...lines.map(invoiceLine),
    ]),
  );

  const qrText = posTicketQrText({
    documentNumber: numbering.documentNumber,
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

// --- Validación de las partes ------------------------------------------------

interface CheckedNumbering extends PosNumbering {
  readonly documentNumber: string;
}

function checkNumbering(
  numbering: PosNumbering,
  number: string,
  issueDate: string,
): CheckedNumbering {
  if (typeof numbering !== 'object' || numbering === null) {
    throw new FiscalError(
      'INVALID_NUMBERING',
      'numbering: falta la resolución',
    );
  }
  const authorizationNumber = code(
    numbering.authorizationNumber,
    'numbering.authorizationNumber',
    AUTHORIZATION_NUMBER,
  );
  const startDate = code(numbering.startDate, 'numbering.startDate', DATE);
  const endDate = code(numbering.endDate, 'numbering.endDate', DATE);
  const prefix = code(numbering.prefix, 'numbering.prefix', PREFIX);
  const numberingError = { error: 'INVALID_NUMBERING' } as const;
  const from = code(
    numbering.from,
    'numbering.from',
    COUNTER(9),
    numberingError,
  );
  const to = code(numbering.to, 'numbering.to', COUNTER(9), numberingError);
  const consecutive = code(number, 'number', COUNTER(16), numberingError);
  // DEAB07 y DEAB08: la resolución está vigente en la fecha de emisión.
  if (issueDate < startDate || issueDate > endDate) {
    throw new FiscalError(
      'INVALID_NUMBERING',
      'La fecha de emisión está fuera de la vigencia de la resolución (DEAB07, DEAB08)',
    );
  }
  // DEAD05: el consecutivo está dentro del rango autorizado.
  if (BigInt(consecutive) < BigInt(from) || BigInt(consecutive) > BigInt(to)) {
    throw new FiscalError(
      'INVALID_NUMBERING',
      `number: ${consecutive} está fuera del rango ${from}-${to} (DEAD05)`,
    );
  }
  return {
    authorizationNumber,
    startDate,
    endDate,
    prefix,
    from,
    to,
    documentNumber: validateDocumentNumber(prefix + consecutive),
  };
}

// --- Elementos ----------------------------------------------------------------

function nameValue(pairs: readonly (readonly [string, string | undefined])[]) {
  return pairs.flatMap(([name, value]) =>
    value === undefined
      ? []
      : [el('Name', null, name), el('Value', null, value)],
  );
}

function extensions(
  doc: PosTicketDocument,
  numbering: CheckedNumbering,
  securityCode: string,
  qrUrl: string,
  totals: CheckedTotals,
): XmlElement {
  const manufacturer = doc.software?.manufacturer;
  const register = doc.cashRegister;
  if (typeof register !== 'object' || register === null) {
    throw new FiscalError(
      'INVALID_TEXT',
      'cashRegister: faltan los datos de la caja',
    );
  }
  return el('ext:UBLExtensions', null, [
    ublExtension(
      dianExtensions(
        doc.software,
        securityCode,
        qrUrl,
        el('sts:InvoiceControl', null, [
          el('sts:InvoiceAuthorization', null, numbering.authorizationNumber),
          el('sts:AuthorizationPeriod', null, [
            el('cbc:StartDate', null, numbering.startDate),
            el('cbc:EndDate', null, numbering.endDate),
          ]),
          el('sts:AuthorizedInvoices', null, [
            numbering.prefix ? el('sts:Prefix', null, numbering.prefix) : null,
            el('sts:From', null, numbering.from),
            el('sts:To', null, numbering.to),
          ]),
        ]),
      ),
    ),
    // DEAB37-DEAB46: obligatoria en el tiquete POS.
    ublExtension(
      el('FabricanteSoftware', null, [
        el(
          'InformacionDelFabricanteDelSoftware',
          null,
          nameValue([
            [
              'NombreApellido',
              text(manufacturer?.name, 'software.manufacturer.name', 500),
            ],
            [
              'RazonSocial',
              optionalText(
                manufacturer?.companyName,
                'software.manufacturer.companyName',
                500,
              ),
            ],
            [
              'NombreSoftware',
              text(
                manufacturer?.softwareName,
                'software.manufacturer.softwareName',
                500,
              ),
            ],
          ]),
        ),
      ]),
    ),
    // §8.2.1.2. Los literales van tal como están en el anexo, con tilde.
    ublExtension(
      el('PuntoVenta', null, [
        el(
          'InformacionCajaVenta',
          null,
          nameValue([
            ['PlacaCaja', text(register.plate, 'cashRegister.plate', 100)],
            [
              'UbicaciónCaja',
              text(register.location, 'cashRegister.location', 100),
            ],
            ['Cajero', text(register.cashier, 'cashRegister.cashier', 100)],
            ['TipoCaja', text(register.type, 'cashRegister.type', 100)],
            [
              'CódigoVenta',
              text(register.saleCode, 'cashRegister.saleCode', 100),
            ],
            ['SubTotal', totals.lineExtension.text],
          ]),
        ),
      ]),
    ),
    // Para la firma del proveedor (ds:Signature, §8.14).
    ublExtension(null),
  ]);
}

function invoiceLine(line: CheckedLine, index: number): XmlElement {
  return el('cac:InvoiceLine', null, [
    el('cbc:ID', null, String(index + 1)),
    el('cbc:InvoicedQuantity', { unitCode: line.unitCode }, line.quantity.text),
    amount('cbc:LineExtensionAmount', line.lineExtension.text),
    lineDiscount(line),
    ...line.taxTotals.map(taxTotal),
    lineItem(line),
    linePrice(line),
  ]);
}
