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
  type CheckedTotals,
  code,
  optionalText,
  text,
} from './pos-ticket-validation';
import type { PosTicketDocument } from './pos-ticket-types';
import {
  checkBuyer,
  type CheckedNumbering,
  checkNumbering,
  checkSecrets,
  customerParty,
  dianExtensions,
  invoiceControl,
  invoiceLine,
  legalMonetaryTotal,
  NIT,
  paymentMeans,
  type PosDocumentSecrets,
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
      ...lines.map((line, i) => invoiceLine(line, i)),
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
        invoiceControl(numbering),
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
