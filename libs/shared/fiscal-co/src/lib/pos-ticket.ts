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
  BUYER_ID_TYPES,
  CURRENCY,
  DIAN_AGENCY_ID,
  DIAN_AGENCY_NAME,
  DIAN_NIT,
  FINAL_CONSUMER_ID_TYPE,
  FINAL_CONSUMER_NAME,
  GTIN_SCHEME,
  INVOICE_SOURCE,
  NAMESPACES,
  NIT_SCHEME_NAME,
  PARTY_TAX_SCHEME_NAME,
  PAYMENT_MEANS_CASH,
  PAYMENT_MEANS_CODES,
  PERSON_TYPE_CODE,
  POS_CUSTOMIZATION_ID,
  POS_INVOICE_TYPE_CODE,
  POS_PROFILE_ID,
  SELLER_STANDARD_SCHEME_ID,
  TAX_LEVEL_CODES,
  UBL_VERSION,
} from './dian-codes';
import { FiscalError } from './fiscal-error';
import { FiscalSecret } from './fiscal-secret';
import { formatFixed, sum } from './fixed-decimal';
import { nitCheckDigit } from './nit';
import { posTicketQrText } from './pos-qr-text';
import {
  type CheckedLine,
  type CheckedTax,
  type CheckedTotals,
  checkDocumentTaxes,
  checkLine,
  checkTotals,
  code,
  optionalText,
  type TaxGroup,
  text,
} from './pos-ticket-validation';
import type {
  PartyTaxSchemeCode,
  PersonType,
  PosAddress,
  PosBuyer,
  PosIssuer,
  PosNumbering,
  PosTicketDocument,
} from './pos-ticket-types';
import { computeSoftwareSecurityCode } from './software-security-code';
import { el, serializeXml, type XmlElement } from './xml-writer';

export interface PosTicketSecrets {
  /** PIN del software: huella `SoftwareSecurityCode` (§14.5). */
  readonly softwarePin: FiscalSecret;
  /**
   * Secreto del CUDE. Hoy es el mismo PIN (§14.1.3); si el proveedor confirma
   * que el POS usa la clave técnica del rango (§14.2), se pasa esa sin tocar
   * el código (`docs/pruebas-de-concepto/fiscal.md`, hallazgo 1).
   */
  readonly cudeKey: FiscalSecret;
}

export interface PosTicket {
  /** XML sin firmar, compacto, UTF-8. */
  readonly xml: string;
  readonly cude: string;
  /** Contenido del QR impreso (§14.3). */
  readonly qrText: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DIGITS = (max: number) => new RegExp(`^\\d{1,${max}}$`);
/** Sin ceros a la izquierda: `01001` daría otro `cbc:ID` con el mismo consecutivo. */
const COUNTER = (max: number) => new RegExp(`^[1-9]\\d{0,${max - 1}}$`);
const PREFIX = /^[A-Za-z0-9]{0,4}$/;
const NIT = /^\d{1,13}$/;
const BUYER_ID = /^\d{1,13}$/;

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

  if (!Array.isArray(doc.lines) || doc.lines.length === 0) {
    throw new FiscalError(
      'INVALID_LINE',
      'lines: el tiquete necesita al menos una línea',
    );
  }
  const lines = doc.lines.map(checkLine);
  const taxes = checkDocumentTaxes(doc.taxSubtotals, lines);
  const totals = checkTotals(doc.totals, lines, taxes);

  const taxAmount = (schemeId: string) =>
    taxes.find((group) => group.schemeId === schemeId)?.amount.text ?? '0.00';
  const otherTaxes = sum(
    taxes
      .filter((group) => group.schemeId !== '01')
      .map((group) => group.amount.fixed),
  );
  const buyerId = buyer?.id ?? FINAL_CONSUMER_ID;

  const cude = computeCude(
    {
      documentNumber: numbering.documentNumber,
      issueDate,
      issueTime,
      lineExtensionAmount: totals.lineExtension.text,
      // ICA (03) no está soportado en esta versión: siempre 0.00.
      taxes: { iva: taxAmount('01'), inc: taxAmount('04'), ica: '0.00' },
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
      el('cac:LegalMonetaryTotal', null, [
        amount('cbc:LineExtensionAmount', totals.lineExtension.text),
        amount('cbc:TaxExclusiveAmount', totals.taxExclusive.text),
        amount('cbc:TaxInclusiveAmount', totals.taxInclusive.text),
        amount('cbc:PayableAmount', totals.payable.text),
      ]),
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
    ivaAmount: taxAmount('01'),
    otherTaxesAmount: formatFixed(otherTaxes, 2),
    payableAmount: totals.payable.text,
    cude,
    qrUrl,
  });

  return { xml, cude, qrText };
}

// --- Validación de las partes ------------------------------------------------

function checkSecrets(secrets: PosTicketSecrets): void {
  if (
    !(secrets?.softwarePin instanceof FiscalSecret) ||
    !(secrets.cudeKey instanceof FiscalSecret)
  ) {
    throw new FiscalError(
      'INVALID_SOFTWARE_CREDENTIAL',
      'Faltan los secretos del software (softwarePin y cudeKey)',
    );
  }
}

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
    DIGITS(14),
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

interface CheckedBuyer {
  readonly idType: string;
  readonly id: string;
  readonly name: string;
  readonly personType: PersonType;
  readonly taxScheme: PartyTaxSchemeCode;
  readonly email?: string;
}

function checkBuyer(buyer: PosBuyer): CheckedBuyer {
  const id: unknown = buyer?.id;
  // §8.2 (DEAK21): numérico de 1 a 13 dígitos. No repite el valor.
  if (typeof id !== 'string' || !BUYER_ID.test(id)) {
    throw new FiscalError(
      'INVALID_IDENTIFICATION',
      'buyer.id: solo dígitos (1 a 13), sin puntos, guiones ni dígito de verificación',
    );
  }
  if (id === FINAL_CONSUMER_ID) {
    throw new FiscalError(
      'INVALID_IDENTIFICATION',
      'buyer: el consumidor final se indica sin comprador, no con su número',
    );
  }
  return {
    idType: code(buyer.idType, 'buyer.idType', BUYER_ID_TYPES),
    id,
    name: text(buyer.name, 'buyer.name', 450),
    personType: personType(buyer.personType, 'buyer.personType'),
    taxScheme: partyTaxScheme(buyer.taxScheme ?? 'ZZ', 'buyer.taxScheme'),
    email: optionalText(buyer.email, 'buyer.email', 450),
  };
}

function personType(value: unknown, field: string): PersonType {
  return code(value, field, Object.keys(PERSON_TYPE_CODE)) as PersonType;
}

function partyTaxScheme(value: unknown, field: string): PartyTaxSchemeCode {
  return code(
    value,
    field,
    Object.keys(PARTY_TAX_SCHEME_NAME),
  ) as PartyTaxSchemeCode;
}

// --- Elementos ----------------------------------------------------------------

const amount = (name: string, value: string) =>
  el(name, { currencyID: CURRENCY }, value);

/** `CompanyID` con DV, de la DIAN (DEAJ21-DEAJ25). */
function companyId(
  id: string,
  schemeName: string,
  withDv: boolean,
): XmlElement {
  return el(
    'cbc:CompanyID',
    {
      schemeAgencyID: DIAN_AGENCY_ID,
      schemeAgencyName: DIAN_AGENCY_NAME,
      ...(withDv ? { schemeID: String(nitCheckDigit(id)) } : {}),
      schemeName,
    },
    id,
  );
}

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
  const software = doc.software;
  const providerNit = code(software?.providerNit, 'software.providerNit', NIT, {
    personal: true,
  });
  const manufacturer = software.manufacturer;
  const register = doc.cashRegister;
  if (typeof register !== 'object' || register === null) {
    throw new FiscalError(
      'INVALID_TEXT',
      'cashRegister: faltan los datos de la caja',
    );
  }
  const dianAgency = {
    schemeAgencyID: DIAN_AGENCY_ID,
    schemeAgencyName: DIAN_AGENCY_NAME,
  };
  const extension = (content: XmlElement | null) =>
    el('ext:UBLExtension', null, [
      el('ext:ExtensionContent', null, content ? [content] : undefined),
    ]);

  return el('ext:UBLExtensions', null, [
    extension(
      el('sts:DianExtensions', null, [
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
        el('sts:InvoiceSource', null, [
          el(
            'cbc:IdentificationCode',
            {
              listAgencyID: INVOICE_SOURCE.listAgencyID,
              listAgencyName: INVOICE_SOURCE.listAgencyName,
              listSchemeURI: INVOICE_SOURCE.listSchemeURI,
            },
            INVOICE_SOURCE.code,
          ),
        ]),
        el('sts:SoftwareProvider', null, [
          el(
            'sts:ProviderID',
            {
              ...dianAgency,
              schemeID: String(nitCheckDigit(providerNit)),
              schemeName: NIT_SCHEME_NAME,
            },
            providerNit,
          ),
          el('sts:SoftwareID', dianAgency, software.softwareId),
        ]),
        el('sts:SoftwareSecurityCode', dianAgency, securityCode),
        el('sts:AuthorizationProvider', null, [
          el(
            'sts:AuthorizationProviderID',
            {
              ...dianAgency,
              schemeID: String(nitCheckDigit(DIAN_NIT)),
              schemeName: NIT_SCHEME_NAME,
            },
            DIAN_NIT,
          ),
        ]),
        el('sts:QRCode', null, qrUrl),
      ]),
    ),
    // DEAB37-DEAB46: obligatoria en el tiquete POS.
    extension(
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
    extension(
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
    extension(null),
  ]);
}

function address(name: string, value: PosAddress, field: string): XmlElement {
  if (typeof value !== 'object' || value === null) {
    throw new FiscalError('INVALID_TEXT', `${field}: falta la dirección`);
  }
  return el(name, null, [
    el(
      'cbc:ID',
      null,
      code(value.municipalityCode, `${field}.municipalityCode`, /^\d{5}$/),
    ),
    el('cbc:CityName', null, text(value.cityName, `${field}.cityName`, 60)),
    value.postalZone == null
      ? null
      : el(
          'cbc:PostalZone',
          null,
          code(value.postalZone, `${field}.postalZone`, /^\d{6}$/),
        ),
    el(
      'cbc:CountrySubentity',
      null,
      text(value.departmentName, `${field}.departmentName`, 60),
    ),
    el(
      'cbc:CountrySubentityCode',
      null,
      code(value.departmentCode, `${field}.departmentCode`, /^\d{2}$/),
    ),
    el('cac:AddressLine', null, [
      el(
        'cbc:Line',
        null,
        text(value.addressLine, `${field}.addressLine`, 300),
      ),
    ]),
    el('cac:Country', null, [
      el('cbc:IdentificationCode', null, 'CO'),
      el('cbc:Name', { languageID: 'es' }, 'Colombia'),
    ]),
  ]);
}

function taxScheme(id: string, name: string): XmlElement {
  return el('cac:TaxScheme', null, [
    el('cbc:ID', null, id),
    el('cbc:Name', null, name),
  ]);
}

function supplierParty(
  issuer: PosIssuer,
  nit: string,
  prefix: string,
): XmlElement {
  const legalName = text(issuer.legalName, 'issuer.legalName', 450);
  const levels = issuer.taxLevelCodes;
  if (!Array.isArray(levels) || levels.length === 0) {
    throw new FiscalError(
      'INVALID_CODE',
      'issuer.taxLevelCodes: indique al menos una responsabilidad',
    );
  }
  const scheme = partyTaxScheme(issuer.taxScheme, 'issuer.taxScheme');
  const registration = optionalText(
    issuer.commercialRegistration,
    'issuer.commercialRegistration',
    12,
  );
  const email = optionalText(issuer.email, 'issuer.email', 450);
  return el('cac:AccountingSupplierParty', null, [
    el(
      'cbc:AdditionalAccountID',
      null,
      PERSON_TYPE_CODE[personType(issuer.personType, 'issuer.personType')],
    ),
    el('cac:Party', null, [
      issuer.tradeName == null
        ? null
        : el('cac:PartyName', null, [
            el(
              'cbc:Name',
              null,
              text(issuer.tradeName, 'issuer.tradeName', 450),
            ),
          ]),
      el('cac:PhysicalLocation', null, [
        address(
          'cac:Address',
          issuer.physicalAddress,
          'issuer.physicalAddress',
        ),
      ]),
      el('cac:PartyTaxScheme', null, [
        el('cbc:RegistrationName', null, legalName),
        companyId(nit, NIT_SCHEME_NAME, true),
        el(
          'cbc:TaxLevelCode',
          null,
          levels
            .map((level, i) =>
              code(level, `issuer.taxLevelCodes[${i}]`, TAX_LEVEL_CODES),
            )
            .join(';'),
        ),
        address(
          'cac:RegistrationAddress',
          issuer.fiscalAddress,
          'issuer.fiscalAddress',
        ),
        taxScheme(scheme, PARTY_TAX_SCHEME_NAME[scheme]),
      ]),
      el('cac:PartyLegalEntity', null, [
        el('cbc:RegistrationName', null, legalName),
        companyId(nit, NIT_SCHEME_NAME, true),
        prefix || registration
          ? el('cac:CorporateRegistrationScheme', null, [
              // DEAJ: debe ser igual a sts:Prefix.
              prefix ? el('cbc:ID', null, prefix) : null,
              registration === undefined
                ? null
                : el('cbc:Name', null, registration),
            ])
          : null,
      ]),
      email === undefined
        ? null
        : el('cac:Contact', null, [el('cbc:ElectronicMail', null, email)]),
    ]),
  ]);
}

function customerParty(buyer: CheckedBuyer | undefined): XmlElement {
  const idType = buyer?.idType ?? FINAL_CONSUMER_ID_TYPE;
  const id = buyer?.id ?? FINAL_CONSUMER_ID;
  const name = buyer?.name ?? FINAL_CONSUMER_NAME;
  const scheme = buyer?.taxScheme ?? 'ZZ';
  const isNit = idType === NIT_SCHEME_NAME;
  return el('cac:AccountingCustomerParty', null, [
    el(
      'cbc:AdditionalAccountID',
      null,
      PERSON_TYPE_CODE[buyer?.personType ?? 'natural'],
    ),
    el('cac:Party', null, [
      el('cac:PartyIdentification', null, [
        el(
          'cbc:ID',
          {
            ...(isNit ? { schemeID: String(nitCheckDigit(id)) } : {}),
            schemeName: idType,
          },
          id,
        ),
      ]),
      el('cac:PartyName', null, [el('cbc:Name', null, name)]),
      el('cac:PartyTaxScheme', null, [
        el('cbc:RegistrationName', null, name),
        companyId(id, idType, isNit),
        taxScheme(scheme, PARTY_TAX_SCHEME_NAME[scheme]),
      ]),
      // DEAK51 (1..1); el correo es opcional para el consumidor final.
      el(
        'cac:Contact',
        null,
        buyer?.email === undefined
          ? undefined
          : [el('cbc:ElectronicMail', null, buyer.email)],
      ),
    ]),
  ]);
}

function paymentMeans(payments: PosTicketDocument['payments']): XmlElement[] {
  if (!Array.isArray(payments) || payments.length === 0) {
    throw new FiscalError(
      'INVALID_CODE',
      'payments: indique al menos un medio de pago',
    );
  }
  return payments.map((payment, i) =>
    el('cac:PaymentMeans', null, [
      // DEAN02: el tiquete POS solo admite contado.
      el('cbc:ID', null, PAYMENT_MEANS_CASH),
      el(
        'cbc:PaymentMeansCode',
        null,
        code(
          payment?.meansCode,
          `payments[${i}].meansCode`,
          PAYMENT_MEANS_CODES,
        ),
      ),
    ]),
  );
}

function taxSubtotal(tax: CheckedTax): XmlElement {
  const perUnit = tax.kind === 'perUnit';
  return el('cac:TaxSubtotal', null, [
    amount('cbc:TaxableAmount', tax.taxable.text),
    amount('cbc:TaxAmount', tax.amount.text),
    perUnit && tax.baseUnitMeasure
      ? el(
          'cbc:BaseUnitMeasure',
          { unitCode: tax.baseUnitMeasure.unitCode },
          tax.baseUnitMeasure.quantity.text,
        )
      : null,
    perUnit && tax.perUnitAmount
      ? amount('cbc:PerUnitAmount', tax.perUnitAmount.text)
      : null,
    el('cac:TaxCategory', null, [
      tax.percent ? el('cbc:Percent', null, tax.percent.text) : null,
      taxScheme(tax.schemeId, tax.name),
    ]),
  ]);
}

function taxTotal(group: TaxGroup): XmlElement {
  return el('cac:TaxTotal', null, [
    amount('cbc:TaxAmount', group.amount.text),
    ...group.subtotals.map(taxSubtotal),
  ]);
}

function invoiceLine(line: CheckedLine, index: number): XmlElement {
  const discount = line.discount;
  return el('cac:InvoiceLine', null, [
    el('cbc:ID', null, String(index + 1)),
    el('cbc:InvoicedQuantity', { unitCode: line.unitCode }, line.quantity.text),
    amount('cbc:LineExtensionAmount', line.lineExtension.text),
    discount
      ? el('cac:AllowanceCharge', null, [
          el('cbc:ID', null, '1'),
          el('cbc:ChargeIndicator', null, 'false'),
          discount.reason === undefined
            ? null
            : el('cbc:AllowanceChargeReason', null, discount.reason),
          el('cbc:MultiplierFactorNumeric', null, discount.percent.text),
          amount('cbc:Amount', discount.amount.text),
          amount('cbc:BaseAmount', discount.baseAmount.text),
        ])
      : null,
    ...line.taxTotals.map(taxTotal),
    el('cac:Item', null, [
      el('cbc:Description', null, line.description),
      line.sellerCode == null
        ? null
        : el('cac:SellersItemIdentification', null, [
            el('cbc:ID', null, line.sellerCode),
          ]),
      line.gtin != null
        ? el('cac:StandardItemIdentification', null, [
            el(
              'cbc:ID',
              {
                schemeID: GTIN_SCHEME.id,
                schemeName: GTIN_SCHEME.name,
                schemeAgencyID: GTIN_SCHEME.agencyId,
              },
              line.gtin,
            ),
          ])
        : line.sellerCode != null
          ? el('cac:StandardItemIdentification', null, [
              el(
                'cbc:ID',
                { schemeID: SELLER_STANDARD_SCHEME_ID },
                line.sellerCode,
              ),
            ])
          : null,
    ]),
    el('cac:Price', null, [
      amount('cbc:PriceAmount', line.unitPrice.text),
      el('cbc:BaseQuantity', { unitCode: line.unitCode }, line.quantity.text),
    ]),
  ]);
}
