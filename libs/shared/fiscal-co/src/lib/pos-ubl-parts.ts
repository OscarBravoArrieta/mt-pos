/**
 * Partes del XML UBL comunes al tiquete POS (`pos-ticket.ts`), a su nota de
 * ajuste (`pos-adjustment-note.ts`) y a la factura (`electronic-invoice.ts`):
 * numeración, extensiones de la DIAN, emisor, adquiriente, medios de pago,
 * tributos e ítem. Anexo DEE v1.0, §8.2 y §8.12.1; anexo de factura v1.9, §6.1.
 * Las reglas se citan con el código del tiquete; en la factura cambia el
 * prefijo (DEAD05 → FAD05).
 */
import { FINAL_CONSUMER_ID, validateDocumentNumber } from './cude';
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
  NIT_SCHEME_NAME,
  NO_TAX_LEVEL,
  PARTY_TAX_SCHEME_NAME,
  PAYMENT_MEANS_CASH,
  PAYMENT_MEANS_CODES,
  PERSON_TYPE_CODE,
  REFERENCE_PRICE_TYPE_CODE,
  SELLER_STANDARD_SCHEME,
  TAX_LEVEL_CODES,
} from './dian-codes';
import { FiscalError } from './fiscal-error';
import { FiscalSecret } from './fiscal-secret';
import { nitCheckDigit } from './nit';
import {
  type CheckedLine,
  type CheckedTax,
  type CheckedTotals,
  code,
  type Dec,
  optionalText,
  price,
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
  PosPayment,
  PosSoftware,
} from './pos-ticket-types';
import { el, type XmlElement } from './xml-writer';

export interface PosDocumentSecrets {
  /** PIN del software: huella `SoftwareSecurityCode` (§14.5). */
  readonly softwarePin: FiscalSecret;
  /**
   * Secreto del CUDE. Hoy es el mismo PIN (§14.1.3); si el proveedor confirma
   * que el POS usa la clave técnica del rango (§14.2), se pasa esa sin tocar
   * el código (`docs/pruebas-de-concepto/fiscal.md`, hallazgo 1).
   */
  readonly cudeKey: FiscalSecret;
}

/** Sin ceros a la izquierda: `01001` daría otro `cbc:ID` con el mismo consecutivo. */
export const COUNTER = (max: number) => new RegExp(`^[1-9]\\d{0,${max - 1}}$`);
export const PREFIX = /^[A-Za-z0-9]{0,4}$/;
export const NIT = /^\d{1,13}$/;
const BUYER_ID = /^\d{1,13}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const AUTHORIZATION_NUMBER = /^\d{1,14}$/;

export function checkSecrets(secrets: PosDocumentSecrets): void {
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

export interface CheckedBuyer {
  readonly idType: string;
  readonly id: string;
  readonly name: string;
  readonly personType: PersonType;
  readonly taxScheme: PartyTaxSchemeCode;
  readonly email?: string;
}

export function checkBuyer(buyer: PosBuyer): CheckedBuyer {
  const id: unknown = buyer?.id;
  // §8.2 (DEAK21): numérico de 1 a 13 dígitos. No repite el valor.
  if (typeof id !== 'string' || !BUYER_ID.test(id)) {
    throw new FiscalError(
      'INVALID_IDENTIFICATION',
      'buyer.id: solo dígitos (1 a 13), sin puntos, guiones ni dígito de verificación',
    );
  }
  return checkedBuyer(buyer, id, BUYER_ID_TYPES);
}

/** Partes del comprador comunes a los tres documentos; `id` ya está validado. */
export function checkedBuyer(
  buyer: Omit<PosBuyer, 'idType'> & { readonly idType: string },
  id: string,
  idTypes: readonly string[],
): CheckedBuyer {
  if (id === FINAL_CONSUMER_ID) {
    throw new FiscalError(
      'INVALID_IDENTIFICATION',
      'buyer: el consumidor final se indica sin comprador, no con su número',
    );
  }
  return {
    idType: code(buyer.idType, 'buyer.idType', idTypes),
    id,
    name: text(buyer.name, 'buyer.name', 450),
    personType: personType(buyer.personType, 'buyer.personType'),
    taxScheme: partyTaxScheme(buyer.taxScheme ?? 'ZZ', 'buyer.taxScheme'),
    email: optionalText(buyer.email, 'buyer.email', 450),
  };
}

export interface CheckedNumbering extends PosNumbering {
  readonly documentNumber: string;
}

/** Vigencia y rango de la resolución, y número del documento. */
export function checkNumbering(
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

export const amount = (name: string, value: string) =>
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

/** `UBLExtension` con su contenido; sin contenido, el lugar de la firma. */
export const ublExtension = (content: XmlElement | null): XmlElement =>
  el('ext:UBLExtension', null, [
    el('ext:ExtensionContent', null, content ? [content] : undefined),
  ]);

/**
 * `sts:DianExtensions`: origen, proveedor y software, huella, DIAN y URL del
 * QR. `invoiceControl` (la resolución de numeración) va en el tiquete y en la factura; la nota
 * no la lleva.
 */
export function dianExtensions(
  software: Pick<PosSoftware, 'providerNit' | 'softwareId'>,
  securityCode: string,
  qrUrl: string,
  invoiceControl: XmlElement | null = null,
): XmlElement {
  const providerNit = code(software?.providerNit, 'software.providerNit', NIT, {
    personal: true,
  });
  const dianAgency = {
    schemeAgencyID: DIAN_AGENCY_ID,
    schemeAgencyName: DIAN_AGENCY_NAME,
  };
  return el('sts:DianExtensions', null, [
    invoiceControl,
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
  ]);
}

/** `sts:InvoiceControl`: resolución, vigencia y rango. */
export function invoiceControl(numbering: CheckedNumbering): XmlElement {
  return el('sts:InvoiceControl', null, [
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
  ]);
}

function address(name: string, value: PosAddress, field: string): XmlElement {
  if (typeof value !== 'object' || value === null) {
    throw new FiscalError('INVALID_TEXT', `${field}: falta la dirección`);
  }
  const departmentCode = code(
    value.departmentCode,
    `${field}.departmentCode`,
    /^\d{2}$/,
  );
  const municipalityCode = code(
    value.municipalityCode,
    `${field}.municipalityCode`,
    /^\d{5}$/,
  );
  // El código DANE del municipio empieza por el de su departamento. Que exista
  // en la lista se valida al registrar la sucursal, no aquí.
  if (!municipalityCode.startsWith(departmentCode)) {
    throw new FiscalError(
      'INVALID_CODE',
      `${field}: el municipio ${municipalityCode} no es del departamento ${departmentCode}`,
    );
  }
  return el(name, null, [
    el('cbc:ID', null, municipalityCode),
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
    el('cbc:CountrySubentityCode', null, departmentCode),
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

/** Responsabilidades fiscales separadas por `;` (§16.5.4.1). */
export function taxLevelCode(
  levels: unknown,
  field: string,
  allowed: readonly string[] = TAX_LEVEL_CODES,
): string {
  if (!Array.isArray(levels) || levels.length === 0) {
    throw new FiscalError(
      'INVALID_CODE',
      `${field}: indique al menos una responsabilidad`,
    );
  }
  const codes = levels.map((level, i) =>
    code(level, `${field}[${i}]`, allowed),
  );
  // §16.5.4.1: R-99-PN es para quien no tiene ninguna de las otras.
  if (
    new Set(codes).size !== codes.length ||
    (codes.length > 1 && codes.includes(NO_TAX_LEVEL))
  ) {
    throw new FiscalError(
      'INVALID_CODE',
      `${field}: responsabilidades repetidas, o ${NO_TAX_LEVEL} junto con otra`,
    );
  }
  return codes.join(';');
}

/**
 * `R-99-PN` para el consumidor final y para quien se identifica sin NIT. Con
 * NIT no se supone nada (puede ser, p. ej., gran contribuyente): `undefined`.
 */
export function buyerTaxLevel(
  buyer:
    | { readonly idType: string; readonly taxLevelCodes?: readonly string[] }
    | null
    | undefined,
  allowed?: readonly string[],
): string | undefined {
  if (buyer?.taxLevelCodes == null) {
    return buyer?.idType === NIT_SCHEME_NAME ? undefined : NO_TAX_LEVEL;
  }
  return taxLevelCode(buyer.taxLevelCodes, 'buyer.taxLevelCodes', allowed);
}

export function supplierParty(
  issuer: Omit<PosIssuer, 'taxLevelCodes'> & {
    readonly taxLevelCodes: readonly string[];
  },
  nit: string,
  prefix: string,
  taxLevels?: readonly string[],
): XmlElement {
  const legalName = text(issuer.legalName, 'issuer.legalName', 450);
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
          taxLevelCode(issuer.taxLevelCodes, 'issuer.taxLevelCodes', taxLevels),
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
        // DEAJ49 y NAAJ49: el grupo es obligatorio; sin prefijo, el ID va vacío
        // (longitud 0 a 4). En el tiquete debe ser igual a sts:Prefix.
        el('cac:CorporateRegistrationScheme', null, [
          el('cbc:ID', null, prefix || undefined),
          registration === undefined
            ? null
            : el('cbc:Name', null, registration),
        ]),
      ]),
      email === undefined
        ? null
        : el('cac:Contact', null, [el('cbc:ElectronicMail', null, email)]),
    ]),
  ]);
}

/** Lo que cambia del adquiriente entre documentos. El tiquete no lleva nada. */
export interface CustomerPartyOptions {
  /** `TaxLevelCode` ya unido con `;`. La nota de ajuste lo exige (NAAK26). */
  readonly taxLevel?: string;
  /** Dirección fiscal (`RegistrationAddress`). */
  readonly fiscalAddress?: PosAddress;
  /** `PartyLegalEntity`: obligatorio en la factura (FAK42). */
  readonly legalEntity?: boolean;
}

export function customerParty(
  buyer: CheckedBuyer | undefined,
  options: CustomerPartyOptions = {},
): XmlElement {
  const { taxLevel, fiscalAddress, legalEntity = false } = options;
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
        taxLevel === undefined ? null : el('cbc:TaxLevelCode', null, taxLevel),
        fiscalAddress == null
          ? null
          : address(
              'cac:RegistrationAddress',
              fiscalAddress,
              'buyer.fiscalAddress',
            ),
        taxScheme(scheme, PARTY_TAX_SCHEME_NAME[scheme]),
      ]),
      legalEntity
        ? el('cac:PartyLegalEntity', null, [
            el('cbc:RegistrationName', null, name),
            companyId(id, idType, isNit),
          ])
        : null,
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

export function paymentMeans(payments: readonly PosPayment[]): XmlElement[] {
  if (!Array.isArray(payments) || payments.length === 0) {
    throw new FiscalError(
      'INVALID_CODE',
      'payments: indique al menos un medio de pago',
    );
  }
  return payments.map((payment, i) =>
    el('cac:PaymentMeans', null, [
      // DEAN02: el tiquete POS solo admite contado; la nota lo repite. En la
      // factura el crédito espera a los fiados (docs/specs/fiscal.md §6).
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

function taxSubtotal(tax: CheckedTax, inLine: boolean): XmlElement {
  const perUnit = tax.kind === 'perUnit';
  return el('cac:TaxSubtotal', null, [
    perUnit && inLine ? null : amount('cbc:TaxableAmount', tax.taxable.text),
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

function buildTaxTotal(group: TaxGroup, inLine: boolean): XmlElement {
  return el('cac:TaxTotal', null, [
    amount('cbc:TaxAmount', group.amount.text),
    ...group.subtotals.map((tax) => taxSubtotal(tax, inLine)),
  ]);
}

/** `TaxTotal` del resumen del documento. Informa las unidades (DEAS05). */
export const taxTotal = (group: TaxGroup): XmlElement =>
  buildTaxTotal(group, false);

/**
 * `TaxTotal` de una línea. Un tributo por unidad (bolsas) no informa
 * `TaxableAmount`: DEAU04, NAAU04 y FAU04 sumarían las unidades como pesos. Su
 * ausencia es solo una notificación (`docs/specs/fiscal.md` §2, «Bolsas»).
 */
export const lineTaxTotal = (group: TaxGroup): XmlElement =>
  buildTaxTotal(group, true);

/** Descuento de la línea que afecta la base gravable. */
export function lineDiscount(line: CheckedLine): XmlElement | null {
  const discount = line.discount;
  if (!discount) return null;
  return el('cac:AllowanceCharge', null, [
    el('cbc:ID', null, '1'),
    el('cbc:ChargeIndicator', null, 'false'),
    discount.reason === undefined
      ? null
      : el('cbc:AllowanceChargeReason', null, discount.reason),
    el('cbc:MultiplierFactorNumeric', null, discount.percent.text),
    amount('cbc:Amount', discount.amount.text),
    amount('cbc:BaseAmount', discount.baseAmount.text),
  ]);
}

/** `Item`: descripción, código interno y código estándar (§16.9). */
export function lineItem(line: CheckedLine): XmlElement {
  return el('cac:Item', null, [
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
              {
                schemeID: SELLER_STANDARD_SCHEME.id,
                schemeName: SELLER_STANDARD_SCHEME.name,
              },
              line.sellerCode,
            ),
          ])
        : null,
  ]);
}

export function legalMonetaryTotal(totals: CheckedTotals): XmlElement {
  return el('cac:LegalMonetaryTotal', null, [
    amount('cbc:LineExtensionAmount', totals.lineExtension.text),
    amount('cbc:TaxExclusiveAmount', totals.taxExclusive.text),
    amount('cbc:TaxInclusiveAmount', totals.taxInclusive.text),
    amount('cbc:PayableAmount', totals.payable.text),
  ]);
}

export function linePrice(line: CheckedLine): XmlElement {
  return el('cac:Price', null, [
    amount('cbc:PriceAmount', line.unitPrice.text),
    el('cbc:BaseQuantity', { unitCode: line.unitCode }, line.quantity.text),
  ]);
}

/** NAAW01 y NAAW03 (FAW01 y FAW03 en la factura): precio de referencia si, y solo si, la línea vale cero. */
export function checkReferencePrice(
  input: { readonly referencePrice?: string },
  line: CheckedLine,
  field: string,
): Dec | undefined {
  const isFree = line.lineExtension.fixed === 0n;
  if (input.referencePrice == null) {
    if (!isFree) return undefined;
    throw new FiscalError(
      'INVALID_LINE',
      `${field}: una línea en cero necesita el valor comercial del producto (NAAW01)`,
    );
  }
  const reference = price(input.referencePrice, field);
  if (!isFree || reference.fixed === 0n) {
    throw new FiscalError(
      'INVALID_LINE',
      `${field}: solo va en una línea en cero y debe ser mayor que cero (NAAV06, NAAW03)`,
    );
  }
  return reference;
}

/** `PricingReference`: valor comercial de una línea en cero. */
export function pricingReference(
  referencePrice: Dec | undefined,
): XmlElement | null {
  if (referencePrice === undefined) return null;
  return el('cac:PricingReference', null, [
    el('cac:AlternativeConditionPrice', null, [
      amount('cbc:PriceAmount', referencePrice.text),
      el('cbc:PriceTypeCode', null, REFERENCE_PRICE_TYPE_CODE),
    ]),
  ]);
}

/** Lo que cambia de la línea en la factura. El tiquete no lleva nada. */
export interface InvoiceLineOptions {
  /** Valor comercial de una línea en cero. */
  readonly referencePrice?: Dec;
}

export function invoiceLine(
  line: CheckedLine,
  index: number,
  { referencePrice }: InvoiceLineOptions = {},
): XmlElement {
  return el('cac:InvoiceLine', null, [
    el('cbc:ID', null, String(index + 1)),
    el('cbc:InvoicedQuantity', { unitCode: line.unitCode }, line.quantity.text),
    amount('cbc:LineExtensionAmount', line.lineExtension.text),
    pricingReference(referencePrice),
    lineDiscount(line),
    ...line.taxTotals.map(lineTaxTotal),
    lineItem(line),
    linePrice(line),
  ]);
}
