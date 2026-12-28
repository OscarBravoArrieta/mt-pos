import { createHash } from 'node:crypto';
import {
  INVOICE,
  INVOICE_SECRETS,
  TECHNICAL_KEY,
} from '../testing/invoice-fixtures';
import {
  BAGS,
  BOGOTA,
  PIN,
  RICE,
  SECRETS,
  TICKET,
} from '../testing/pos-fixtures';
import { count, fiscalError, nodes, parse, str } from '../testing/xml';
import { buildCudeSeed, type CudeDocument, FINAL_CONSUMER_ID } from './cude';
import { computeCufe } from './cufe';
import { buildElectronicInvoice } from './electronic-invoice';
import type {
  ElectronicInvoiceDocument,
  InvoiceBuyer,
} from './electronic-invoice-types';
import type { FiscalErrorCode } from './fiscal-error';
import { FiscalSecret } from './fiscal-secret';
import { buildPosTicket } from './pos-ticket';

// Implementación independiente (OpenSSL de Node) para contrastar el CUFE.
const nodeSha384 = (value: string) =>
  createHash('sha384').update(value, 'utf8').digest('hex');

const TOTALS = '/inv:Invoice/cac:LegalMonetaryTotal';
const SUPPLIER = '/inv:Invoice/cac:AccountingSupplierParty/cac:Party';
const CUSTOMER = '/inv:Invoice/cac:AccountingCustomerParty/cac:Party';
const EXTENSION = '/inv:Invoice/ext:UBLExtensions/ext:UBLExtension';
const DIAN = `${EXTENSION}[1]/ext:ExtensionContent/sts:DianExtensions`;

const taxOf = (doc: Node, id: string) =>
  str(
    `/inv:Invoice/cac:TaxTotal[cac:TaxSubtotal/cac:TaxCategory/cac:TaxScheme/cbc:ID='${id}']/cbc:TaxAmount`,
    doc,
  ) || '0.00';

/** CUFE recalculado desde el XML con las XPath de §11.2 y OpenSSL. */
const cufeFromXml = (doc: Node, technicalKey: string) =>
  nodeSha384(
    [
      str('/inv:Invoice/cbc:ID', doc),
      str('/inv:Invoice/cbc:IssueDate', doc),
      str('/inv:Invoice/cbc:IssueTime', doc),
      str(`${TOTALS}/cbc:LineExtensionAmount`, doc),
      '01',
      taxOf(doc, '01'),
      '04',
      taxOf(doc, '04'),
      '03',
      taxOf(doc, '03'),
      str(`${TOTALS}/cbc:PayableAmount`, doc),
      str(`${SUPPLIER}/cac:PartyTaxScheme/cbc:CompanyID`, doc),
      str(`${CUSTOMER}/cac:PartyTaxScheme/cbc:CompanyID`, doc),
      technicalKey,
      str('/inv:Invoice/cbc:ProfileExecutionID', doc),
    ].join(''),
  );

const withInvoice = (
  patch: Partial<ElectronicInvoiceDocument>,
): ElectronicInvoiceDocument => ({ ...INVOICE, ...patch });
const withBuyer = (patch: Partial<InvoiceBuyer>) =>
  withInvoice({ buyer: { ...(INVOICE.buyer as InvoiceBuyer), ...patch } });

// Ejemplo oficial: anexo de factura v1.9, §11.2.1.
const OFFICIAL: CudeDocument = {
  documentNumber: '323200000129',
  issueDate: '2019-01-16',
  issueTime: '10:53:10-05:00',
  lineExtensionAmount: '1500000.00',
  taxes: { iva: '285000.00', inc: '0.00', ica: '0.00' },
  payableAmount: '1785000.00',
  issuerNit: '700085371',
  buyerId: '800199436',
  environment: 'production',
};
const OFFICIAL_KEY = '693ff6f2a553c3646a063436fd4dd9ded0311471';
const OFFICIAL_CUFE =
  '8bb918b19ba22a694f1da11c643b5e9de39adf60311cf179179e9b33381030bcd4c3c3f156c506ed5908f9276f5bd9b4';

describe('computeCufe', () => {
  const key = FiscalSecret.technicalKey(OFFICIAL_KEY);

  it('reproduce el ejemplo oficial del anexo (§11.2.1)', () => {
    expect(computeCufe(OFFICIAL, key)).toBe(OFFICIAL_CUFE);
  });

  it('admite un comprador alfanumérico, que el tiquete rechaza', () => {
    const doc = { ...OFFICIAL, buyerId: 'AB123456' };
    expect(computeCufe(doc, key)).toMatch(/^[0-9a-f]{96}$/);
    expect(fiscalError(() => buildCudeSeed(doc, key)).code).toBe(
      'INVALID_IDENTIFICATION',
    );
  });
});

describe('buildElectronicInvoice', () => {
  const invoice = buildElectronicInvoice(INVOICE, INVOICE_SECRETS);
  const doc = parse(invoice.xml);

  it('una factura completa con los datos del ejemplo oficial da su CUFE', () => {
    const tax = {
      kind: 'percent',
      schemeId: '01',
      percent: '19',
      taxableAmount: '1500000',
      taxAmount: '285000',
    } as const;
    const result = buildElectronicInvoice(
      withInvoice({
        environment: 'production',
        issuedAt: new Date('2019-01-16T15:53:10Z'),
        number: '200000129',
        numbering: {
          authorizationNumber: '18760000001',
          startDate: '2019-01-01',
          endDate: '2019-12-31',
          prefix: '323',
          from: '200000000',
          to: '300000000',
        },
        issuer: { ...INVOICE.issuer, nit: '700085371' },
        buyer: { ...(INVOICE.buyer as InvoiceBuyer), id: '800199436' },
        lines: [
          {
            ...RICE,
            quantity: '1',
            unitPrice: '1500000',
            lineExtensionAmount: '1500000',
            taxes: [tax],
          },
        ],
        taxSubtotals: [tax],
        totals: {
          lineExtensionAmount: '1500000',
          taxExclusiveAmount: '1500000',
          taxInclusiveAmount: '1785000',
          payableAmount: '1785000',
        },
      }),
      {
        ...INVOICE_SECRETS,
        technicalKey: FiscalSecret.technicalKey(OFFICIAL_KEY),
      },
    );
    expect(result.cufe).toBe(OFFICIAL_CUFE);
  });

  it('el CUFE recalculado desde el XML con la clave técnica coincide con cbc:UUID', () => {
    expect(str('/inv:Invoice/cbc:UUID', doc)).toBe(invoice.cufe);
    expect(cufeFromXml(doc, TECHNICAL_KEY)).toBe(invoice.cufe);
  });

  it('arma el encabezado de la factura (§6.1)', () => {
    const header = (name: string) => str(`/inv:Invoice/cbc:${name}`, doc);
    expect(header('UBLVersionID')).toBe('UBL 2.1');
    expect(header('CustomizationID')).toBe('10');
    expect(header('ProfileID')).toBe('DIAN 2.1: Factura Electrónica de Venta');
    expect(header('ProfileExecutionID')).toBe('2');
    expect(header('ID')).toBe('FE25');
    expect(header('UUID/@schemeID')).toBe('2');
    expect(header('UUID/@schemeName')).toBe('CUFE-SHA384');
    expect(header('IssueDate')).toBe('2026-12-28');
    expect(header('IssueTime')).toBe('10:30:00-05:00');
    expect(header('InvoiceTypeCode')).toBe('01');
    expect(header('DocumentCurrencyCode')).toBe('COP');
    expect(header('LineCountNumeric')).toBe('4');
  });

  it('sigue el orden de elementos del XSD de UBL 2.1', () => {
    const tags = (path: string) =>
      nodes(`${path}/*`, doc).map((node) => (node as Element).tagName);
    expect(tags('/inv:Invoice').slice(12)).toEqual([
      'cac:AccountingSupplierParty',
      'cac:AccountingCustomerParty',
      'cac:PaymentMeans',
      'cac:TaxTotal',
      'cac:TaxTotal',
      'cac:LegalMonetaryTotal',
      ...Array(4).fill('cac:InvoiceLine'),
    ]);
    expect(tags(CUSTOMER)).toEqual([
      'cac:PartyIdentification',
      'cac:PartyName',
      'cac:PartyTaxScheme',
      'cac:PartyLegalEntity',
      'cac:Contact',
    ]);
    expect(tags('/inv:Invoice/cac:InvoiceLine[4]')).toEqual([
      'cbc:ID',
      'cbc:InvoicedQuantity',
      'cbc:LineExtensionAmount',
      'cac:PricingReference',
      'cac:TaxTotal',
      'cac:Item',
      'cac:Price',
    ]);
  });

  it('lleva solo DianExtensions, con la resolución, y el lugar de la firma', () => {
    expect(count(EXTENSION, doc)).toBe(2);
    expect(count(`${EXTENSION}[2]/ext:ExtensionContent/*`, doc)).toBe(0);
    expect(
      str(`${DIAN}/sts:InvoiceControl/sts:AuthorizedInvoices/sts:Prefix`, doc),
    ).toBe('FE');
    expect(
      str(
        `${SUPPLIER}/cac:PartyLegalEntity/cac:CorporateRegistrationScheme/cbc:ID`,
        doc,
      ),
    ).toBe('FE');
    expect(str(`${DIAN}/sts:SoftwareSecurityCode`, doc)).toBe(
      nodeSha384(INVOICE.software.softwareId + PIN + 'FE25'),
    );
    expect(str(`${DIAN}/sts:QRCode`, doc)).toBe(
      `https://catalogo-vpfe-hab.dian.gov.co/document/searchqr?documentkey=${invoice.cufe}`,
    );
  });

  it('informa el comprador en los tres grupos, con DV, dirección y correo', () => {
    for (const path of [
      'cac:PartyIdentification/cbc:ID',
      'cac:PartyTaxScheme/cbc:CompanyID',
      'cac:PartyLegalEntity/cbc:CompanyID',
    ]) {
      expect(str(`${CUSTOMER}/${path}`, doc)).toBe('860002964');
      expect(str(`${CUSTOMER}/${path}/@schemeName`, doc)).toBe('31');
      expect(str(`${CUSTOMER}/${path}/@schemeID`, doc)).toBe('4');
    }
    expect(
      str(`${CUSTOMER}/cac:PartyLegalEntity/cbc:RegistrationName`, doc),
    ).toBe('Cliente Empresa S.A.');
    expect(str(`${CUSTOMER}/cac:PartyTaxScheme/cbc:TaxLevelCode`, doc)).toBe(
      'O-13;O-48',
    );
    expect(
      str(`${CUSTOMER}/cac:PartyTaxScheme/cac:RegistrationAddress/cbc:ID`, doc),
    ).toBe('11001');
    expect(str(`${CUSTOMER}/cac:Contact/cbc:ElectronicMail`, doc)).toBe(
      'compras@cliente.co',
    );
  });

  it('sin comprador factura al consumidor final', () => {
    const result = buildElectronicInvoice(
      withInvoice({ buyer: undefined }),
      INVOICE_SECRETS,
    );
    const parsed = parse(result.xml);
    expect(str(`${CUSTOMER}/cac:PartyLegalEntity/cbc:CompanyID`, parsed)).toBe(
      FINAL_CONSUMER_ID,
    );
    expect(str(`${CUSTOMER}/cac:PartyTaxScheme/cbc:TaxLevelCode`, parsed)).toBe(
      'R-99-PN',
    );
    expect(
      str(`${CUSTOMER}/cac:PartyTaxScheme/cac:TaxScheme/cbc:ID`, parsed),
    ).toBe('ZZ');
    expect(count(`${CUSTOMER}/cac:Contact`, parsed)).toBe(1);
    expect(cufeFromXml(parsed, TECHNICAL_KEY)).toBe(result.cufe);
  });

  it('con NIT y sin responsabilidades no supone ninguna', () => {
    const result = buildElectronicInvoice(
      withBuyer({ taxLevelCodes: undefined }),
      INVOICE_SECRETS,
    );
    expect(
      count(
        `${CUSTOMER}/cac:PartyTaxScheme/cbc:TaxLevelCode`,
        parse(result.xml),
      ),
    ).toBe(0);
  });

  it('acepta un pasaporte con letras (FAK21) y lo lleva al CUFE', () => {
    const result = buildElectronicInvoice(
      withBuyer({
        idType: '41',
        id: 'AB123456',
        personType: 'natural',
        taxLevelCodes: undefined,
      }),
      INVOICE_SECRETS,
    );
    const parsed = parse(result.xml);
    expect(cufeFromXml(parsed, TECHNICAL_KEY)).toBe(result.cufe);
    expect(result.qrText).toContain('DocAdq: AB123456');
    expect(str(`${CUSTOMER}/cac:PartyTaxScheme/cbc:TaxLevelCode`, parsed)).toBe(
      'R-99-PN',
    );
  });

  it('pone el precio de referencia solo en la línea en cero (FAW03)', () => {
    expect(count('//cac:PricingReference', doc)).toBe(1);
    expect(
      str(
        '/inv:Invoice/cac:InvoiceLine[4]/cac:PricingReference/cac:AlternativeConditionPrice/cbc:PriceAmount',
        doc,
      ),
    ).toBe('100.000000');
  });

  it('la base imponible cumple FAU04 literal: las bolsas no suman unidades', () => {
    // La regla de la DIAN suma la base del primer TaxTotal de cada línea.
    const base = Number(
      str(
        'sum(/inv:Invoice/cac:InvoiceLine/cac:TaxTotal[1]/cac:TaxSubtotal/cbc:TaxableAmount)',
        doc,
      ),
    ).toFixed(2);
    expect(str(`${TOTALS}/cbc:TaxExclusiveAmount`, doc)).toBe(base);
    const bags = '/inv:Invoice/cac:InvoiceLine[4]/cac:TaxTotal/cac:TaxSubtotal';
    expect(count(`${bags}/cbc:TaxableAmount`, doc)).toBe(0);
    expect(str(`${bags}/cbc:PerUnitAmount`, doc)).toBe('75.00');
    // En el resumen sí van las unidades: FAS05 las exige.
    expect(
      str(
        "/inv:Invoice/cac:TaxTotal/cac:TaxSubtotal[cac:TaxCategory/cac:TaxScheme/cbc:ID='22']/cbc:TaxableAmount",
        doc,
      ),
    ).toBe('2.0000');
  });

  it('el QR usa la etiqueta CUFE y los campos del XML (§11.7)', () => {
    expect(invoice.qrText.split('\n')).toEqual([
      'NumFac: FE25',
      'FecFac: 2026-12-28',
      'HorFac: 10:30:00-05:00',
      'NitFac: 900123456',
      'DocAdq: 860002964',
      `ValFac: ${str(`${TOTALS}/cbc:LineExtensionAmount`, doc)}`,
      `ValIva: ${taxOf(doc, '01')}`,
      `ValOtroIm: ${taxOf(doc, '22')}`,
      `ValTolFac: ${str(`${TOTALS}/cbc:PayableAmount`, doc)}`,
      `CUFE: ${invoice.cufe}`,
      str(`${DIAN}/sts:QRCode`, doc),
    ]);
  });

  it('una línea con IVA, INC e ICUI cuenta la base una vez; en producción', () => {
    const tax = (schemeId: string, percent: string, taxAmount: string) =>
      ({
        kind: 'percent',
        schemeId,
        percent,
        taxableAmount: '10000',
        taxAmount,
      }) as const;
    const taxes = [
      tax('01', '19', '1900'),
      tax('04', '8', '800'),
      tax('35', '20', '2000'),
    ];
    const result = buildElectronicInvoice(
      withInvoice({
        environment: 'production',
        numbering: { ...INVOICE.numbering, prefix: '' },
        lines: [
          {
            ...RICE,
            quantity: '1',
            unitPrice: '10000',
            lineExtensionAmount: '10000',
            taxes,
          },
        ],
        taxSubtotals: taxes,
        totals: {
          lineExtensionAmount: '10000',
          taxExclusiveAmount: '10000',
          taxInclusiveAmount: '14700',
          payableAmount: '14700',
        },
      }),
      INVOICE_SECRETS,
    );
    const parsed = parse(result.xml);
    expect(str('/inv:Invoice/cbc:ID', parsed)).toBe('25');
    expect(count('//sts:Prefix', parsed)).toBe(0);
    expect(taxOf(parsed, '04')).toBe('800.00');
    expect(cufeFromXml(parsed, TECHNICAL_KEY)).toBe(result.cufe);
    expect(result.qrText).toContain('ValOtroIm: 2800.00');
    expect(result.qrText).toContain(
      `https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${result.cufe}`,
    );
  });

  it('es determinista y no expone los secretos', () => {
    expect(buildElectronicInvoice(INVOICE, INVOICE_SECRETS)).toEqual(invoice);
    for (const secret of [PIN, TECHNICAL_KEY]) {
      expect(invoice.xml).not.toContain(secret);
      expect(invoice.qrText).not.toContain(secret);
    }
  });
});

describe('buildElectronicInvoice: rechazos antes de imprimir', () => {
  const reject = (doc: ElectronicInvoiceDocument) =>
    fiscalError(() => buildElectronicInvoice(doc, INVOICE_SECRETS));

  it.each<[string, ElectronicInvoiceDocument, FiscalErrorCode]>([
    [
      'emisor sin correo (FAJ71)',
      withInvoice({ issuer: { ...INVOICE.issuer, email: '' } }),
      'INVALID_TEXT',
    ],
    [
      'comprador sin correo (FAK55)',
      withBuyer({ email: undefined as unknown as string }),
      'INVALID_TEXT',
    ],
    [
      'cédula con letras',
      withBuyer({ idType: '13', id: 'AB1234' }),
      'INVALID_IDENTIFICATION',
    ],
    [
      'NIT con cero a la izquierda (FAK21)',
      withBuyer({ id: '0860002964' }),
      'INVALID_IDENTIFICATION',
    ],
    [
      'consumidor final escrito como comprador',
      withBuyer({ idType: '13', id: FINAL_CONSUMER_ID }),
      'INVALID_IDENTIFICATION',
    ],
    [
      'tipo de documento desconocido',
      withBuyer({ idType: '99' as '13' }),
      'INVALID_CODE',
    ],
    [
      'consecutivo fuera del rango (FAD05)',
      withInvoice({ number: '5001' }),
      'INVALID_NUMBERING',
    ],
    [
      'resolución vencida (FAB08)',
      withInvoice({
        numbering: { ...INVOICE.numbering, endDate: '2026-12-27' },
      }),
      'INVALID_NUMBERING',
    ],
    [
      'línea en cero sin precio de referencia (FAW01)',
      withInvoice({ lines: [...INVOICE.lines.slice(0, 3), BAGS] }),
      'INVALID_LINE',
    ],
    [
      'total que no cuadra (FAU14)',
      withInvoice({ totals: { ...TICKET.totals, payableAmount: '34000' } }),
      'INCONSISTENT_TOTALS',
    ],
    [
      'resolución que aún no empieza (FAB07)',
      withInvoice({
        numbering: { ...INVOICE.numbering, startDate: '2026-12-29' },
      }),
      'INVALID_NUMBERING',
    ],
    [
      'dirección del comprador con municipio de otro departamento',
      withBuyer({ fiscalAddress: { ...BOGOTA, departmentCode: '05' } }),
      'INVALID_CODE',
    ],
    [
      'factura sin medio de pago',
      withInvoice({ payments: [] }),
      'INVALID_CODE',
    ],
    ['documento ausente', null as never, 'INVALID_TEXT'],
  ])('rechaza: %s', (_, doc, code) => {
    expect(reject(doc).code).toBe(code);
  });

  it('rechaza los secretos cruzados: darían un CUFE erróneo sin aviso', () => {
    const error = fiscalError(() =>
      buildElectronicInvoice(INVOICE, {
        softwarePin: INVOICE_SECRETS.technicalKey,
        technicalKey: INVOICE_SECRETS.softwarePin,
      }),
    );
    expect(error.code).toBe('INVALID_SOFTWARE_CREDENTIAL');
  });

  it.each<[InvoiceBuyer['idType'], string, boolean]>([
    ['13', '12', false],
    ['13', '123', true],
    ['13', '1'.repeat(15), true],
    ['13', '1'.repeat(16), false],
    ['41', 'AB', false],
    ['41', 'A'.repeat(20), true],
    ['41', 'A'.repeat(21), false],
    ['41', 'AB-123', false],
  ])('longitud de la identificación: tipo %s, %s → %s', (idType, id, ok) => {
    const build = () =>
      buildElectronicInvoice(withBuyer({ idType, id }), INVOICE_SECRETS);
    if (ok) expect(build).not.toThrow();
    else expect(fiscalError(build).code).toBe('INVALID_IDENTIFICATION');
  });

  it('los errores no repiten los datos del comprador', () => {
    const id = reject(withBuyer({ id: '860.002.964' }));
    expect(id.message).not.toContain('860.002.964');
    const email = reject(withBuyer({ email: 'compras-cliente' }));
    expect(email.message).not.toContain('compras-cliente');
  });

  it('exige la clave técnica del rango', () => {
    const error = fiscalError(() =>
      buildElectronicInvoice(INVOICE, {
        softwarePin: INVOICE_SECRETS.softwarePin,
      } as never),
    );
    expect(error.code).toBe('INVALID_SOFTWARE_CREDENTIAL');
  });

  it('O-48 y O-49 son solo de la factura: el tiquete los rechaza', () => {
    const issuer = { ...TICKET.issuer, taxLevelCodes: ['O-48' as 'O-47'] };
    expect(
      fiscalError(() => buildPosTicket({ ...TICKET, issuer }, SECRETS)).code,
    ).toBe('INVALID_CODE');
  });
});
