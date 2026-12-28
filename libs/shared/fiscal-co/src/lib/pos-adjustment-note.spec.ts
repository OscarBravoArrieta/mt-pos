import { createHash } from 'node:crypto';
import {
  BAGS,
  COFFEE,
  NOTE,
  PIN,
  RICE,
  SECRETS,
  SODA,
  TICKET,
} from '../testing/pos-fixtures';
import { count, fiscalError, nodes, parse, str } from '../testing/xml';
import { FINAL_CONSUMER_ID } from './cude';
import { FiscalSecret } from './fiscal-secret';
import { buildPosAdjustmentNote } from './pos-adjustment-note';
import type { PosAdjustmentNoteDocument } from './pos-adjustment-note-types';
import { buildPosTicket } from './pos-ticket';

// Implementación independiente (OpenSSL de Node) para contrastar el CUDE.
const nodeSha384 = (value: string) =>
  createHash('sha384').update(value, 'utf8').digest('hex');

const taxOf = (doc: Node, id: string) =>
  str(
    `/cn:CreditNote/cac:TaxTotal[cac:TaxSubtotal/cac:TaxCategory/cac:TaxScheme/cbc:ID='${id}']/cbc:TaxAmount`,
    doc,
  ) || '0.00';

/** CUDE recalculado desde el XML con las XPath de §14.1.6 y OpenSSL. */
function cudeFromXml(doc: Node, secret: string): string {
  const total = '/cn:CreditNote/cac:LegalMonetaryTotal';
  const company = 'cac:Party/cac:PartyTaxScheme/cbc:CompanyID';
  return nodeSha384(
    [
      str('/cn:CreditNote/cbc:ID', doc),
      str('/cn:CreditNote/cbc:IssueDate', doc),
      str('/cn:CreditNote/cbc:IssueTime', doc),
      str(`${total}/cbc:LineExtensionAmount`, doc),
      '01',
      taxOf(doc, '01'),
      '04',
      taxOf(doc, '04'),
      '03',
      taxOf(doc, '03'),
      str(`${total}/cbc:PayableAmount`, doc),
      str(`/cn:CreditNote/cac:AccountingSupplierParty/${company}`, doc),
      str(`/cn:CreditNote/cac:AccountingCustomerParty/${company}`, doc),
      secret,
      str('/cn:CreditNote/cbc:ProfileExecutionID', doc),
    ].join(''),
  );
}

const tagNames = (path: string, doc: Node) =>
  nodes(`${path}/*`, doc).map((node) => (node as Element).tagName);

const withNote = (
  patch: Partial<PosAdjustmentNoteDocument>,
): PosAdjustmentNoteDocument => ({ ...NOTE, ...patch });

describe('buildPosAdjustmentNote', () => {
  const note = buildPosAdjustmentNote(NOTE, SECRETS);
  const doc = parse(note.xml);

  it('reproduce el ejemplo oficial de la nota de ajuste (§14.1.5)', () => {
    const tax = {
      kind: 'percent',
      schemeId: '01',
      percent: '19',
      taxableAmount: '5000.00',
      taxAmount: '950.00',
    } as const;
    const official = buildPosAdjustmentNote(
      withNote({
        environment: 'production',
        issuedAt: new Date('2019-01-12T07:00:00-05:00'),
        prefix: '',
        number: '8110007871',
        original: {
          ...NOTE.original,
          issuedAt: new Date('2019-01-11T12:00:00-05:00'),
        },
        issuer: { ...NOTE.issuer, nit: '900373076' },
        buyer: {
          idType: '13',
          id: '8355990',
          name: 'Cliente del ejemplo',
          personType: 'natural',
        },
        lines: [
          {
            quantity: '1',
            unitCode: '94',
            description: 'Producto del ejemplo',
            sellerCode: 'EJ-1',
            unitPrice: '5000',
            lineExtensionAmount: '5000.00',
            taxes: [tax],
          },
        ],
        taxSubtotals: [tax],
        totals: {
          lineExtensionAmount: '5000.00',
          taxExclusiveAmount: '5000.00',
          taxInclusiveAmount: '5950.00',
          payableAmount: '5950.00',
        },
      }),
      {
        softwarePin: FiscalSecret.softwarePin('12301'),
        cudeKey: FiscalSecret.softwarePin('12301'),
      },
    );
    expect(official.cude).toBe(
      '907e4444decc9e59c160a2fb3b6659b33dc5b632a5008922b9a62f83f757b1c448e47f5867f2b50dbdb96f48c7681168',
    );
  });

  it('el CUDE recalculado desde el XML con las XPath de §14.1.6 coincide con cbc:UUID', () => {
    expect(str('/cn:CreditNote/cbc:UUID', doc)).toBe(note.cude);
    expect(cudeFromXml(doc, PIN)).toBe(note.cude);
  });

  it('arma el encabezado de la nota (§8.12.1)', () => {
    const header = (name: string) => str(`/cn:CreditNote/cbc:${name}`, doc);
    expect(header('UBLVersionID')).toBe('UBL 2.1');
    expect(header('CustomizationID')).toBe('20');
    expect(header('ProfileID')).toBe(
      'DIAN 2.1: Nota de ajuste crédito al documento equivalente',
    );
    expect(header('ProfileExecutionID')).toBe('2');
    expect(header('ID')).toBe('NA15');
    expect(header('UUID/@schemeID')).toBe('2');
    expect(header('UUID/@schemeName')).toBe('CUDE-SHA384');
    expect(header('IssueDate')).toBe('2026-12-29');
    expect(header('IssueTime')).toBe('08:05:09-05:00');
    expect(header('CreditNoteTypeCode')).toBe('94');
    expect(header('DocumentCurrencyCode')).toBe('COP');
    expect(header('LineCountNumeric')).toBe('3');
  });

  it('sigue el orden de elementos del XSD de UBL 2.1', () => {
    const withAll = parse(
      buildPosAdjustmentNote(
        withNote({ notes: ['Se revisó el empaque con el cliente'] }),
        SECRETS,
      ).xml,
    );
    expect(tagNames('/cn:CreditNote', withAll)).toEqual([
      'ext:UBLExtensions',
      'cbc:UBLVersionID',
      'cbc:CustomizationID',
      'cbc:ProfileID',
      'cbc:ProfileExecutionID',
      'cbc:ID',
      'cbc:UUID',
      'cbc:IssueDate',
      'cbc:IssueTime',
      'cbc:CreditNoteTypeCode',
      'cbc:Note',
      'cbc:DocumentCurrencyCode',
      'cbc:LineCountNumeric',
      'cac:DiscrepancyResponse',
      'cac:BillingReference',
      'cac:AccountingSupplierParty',
      'cac:AccountingCustomerParty',
      'cac:PaymentMeans',
      'cac:TaxTotal',
      'cac:TaxTotal',
      'cac:LegalMonetaryTotal',
      'cac:CreditNoteLine',
      'cac:CreditNoteLine',
      'cac:CreditNoteLine',
    ]);
    // En CreditNoteLine los tributos van antes del descuento (al revés que en
    // InvoiceLine).
    expect(tagNames('/cn:CreditNote/cac:CreditNoteLine[2]', withAll)).toEqual([
      'cbc:ID',
      'cbc:CreditedQuantity',
      'cbc:LineExtensionAmount',
      'cac:TaxTotal',
      'cac:AllowanceCharge',
      'cac:Item',
      'cac:Price',
    ]);
  });

  it('referencia el tiquete corregido y el concepto (NABF, NABG)', () => {
    const ref =
      '/cn:CreditNote/cac:BillingReference/cac:InvoiceDocumentReference';
    expect(str(`${ref}/cbc:ID`, doc)).toBe('POS1001');
    expect(str(`${ref}/cbc:UUID`, doc)).toBe(NOTE.original.cude);
    expect(str(`${ref}/cbc:UUID/@schemeName`, doc)).toBe('CUDE-SHA384');
    expect(str(`${ref}/cbc:IssueDate`, doc)).toBe('2026-12-28');
    expect(str(`${ref}/cbc:DocumentTypeCode`, doc)).toBe('20');
    const reason = '/cn:CreditNote/cac:DiscrepancyResponse';
    expect(str(`${reason}/cbc:ResponseCode`, doc)).toBe('1');
    expect(str(`${reason}/cbc:Description`, doc)).toBe(
      'El cliente devuelve productos en mal estado',
    );
  });

  it('la referencia coincide con el XML del tiquete original', () => {
    const ticket = buildPosTicket(TICKET, SECRETS);
    const ticketDoc = parse(ticket.xml);
    const linked = parse(
      buildPosAdjustmentNote(
        withNote({ original: { ...NOTE.original, cude: ticket.cude } }),
        SECRETS,
      ).xml,
    );
    const ref =
      '/cn:CreditNote/cac:BillingReference/cac:InvoiceDocumentReference';
    for (const [field, source] of [
      ['ID', 'ID'],
      ['UUID', 'UUID'],
      ['IssueDate', 'IssueDate'],
      ['DocumentTypeCode', 'InvoiceTypeCode'],
    ]) {
      expect(str(`${ref}/cbc:${field}`, linked)).toBe(
        str(`/inv:Invoice/cbc:${source}`, ticketDoc),
      );
    }
  });

  it('lleva DianExtensions sin resolución y un UBLExtension vacío para la firma', () => {
    const ext = '/cn:CreditNote/ext:UBLExtensions/ext:UBLExtension';
    const dian = `${ext}[1]/ext:ExtensionContent/sts:DianExtensions`;
    expect(count(ext, doc)).toBe(2);
    expect(tagNames(dian, doc)).toEqual([
      'sts:InvoiceSource',
      'sts:SoftwareProvider',
      'sts:SoftwareSecurityCode',
      'sts:AuthorizationProvider',
      'sts:QRCode',
    ]);
    expect(str(`${dian}/sts:SoftwareSecurityCode`, doc)).toBe(
      nodeSha384(NOTE.software.softwareId + PIN + 'NA15'),
    );
    expect(count(`${ext}[2]/ext:ExtensionContent/*`, doc)).toBe(0);
  });

  it('informa emisor con el prefijo de la nota y consumidor final con R-99-PN (NAAJ50, NAAK26)', () => {
    expect(
      str(
        '/cn:CreditNote/cac:AccountingSupplierParty/cac:Party/cac:PartyLegalEntity/cac:CorporateRegistrationScheme/cbc:ID',
        doc,
      ),
    ).toBe('NA');
    const scheme =
      '/cn:CreditNote/cac:AccountingCustomerParty/cac:Party/cac:PartyTaxScheme';
    expect(tagNames(scheme, doc)).toEqual([
      'cbc:RegistrationName',
      'cbc:CompanyID',
      'cbc:TaxLevelCode',
      'cac:TaxScheme',
    ]);
    expect(str(`${scheme}/cbc:CompanyID`, doc)).toBe(FINAL_CONSUMER_ID);
    expect(str(`${scheme}/cbc:CompanyID/@schemeName`, doc)).toBe('13');
    expect(str(`${scheme}/cbc:TaxLevelCode`, doc)).toBe('R-99-PN');
  });

  it('sin prefijo ni matrícula informa igual el grupo de registro (NAAJ49)', () => {
    const result = buildPosAdjustmentNote(
      withNote({
        prefix: '',
        issuer: { ...NOTE.issuer, commercialRegistration: undefined },
      }),
      SECRETS,
    );
    const group =
      '/cn:CreditNote/cac:AccountingSupplierParty/cac:Party/cac:PartyLegalEntity/cac:CorporateRegistrationScheme';
    const parsed = parse(result.xml);
    expect(tagNames(group, parsed)).toEqual(['cbc:ID']);
    expect(str(`${group}/cbc:ID`, parsed)).toBe('');
  });

  it('informa las responsabilidades del comprador con NIT', () => {
    const result = buildPosAdjustmentNote(
      withNote({
        buyer: {
          idType: '31',
          id: '860002964',
          name: 'Cliente Empresa S.A.',
          personType: 'legal',
          taxLevelCodes: ['O-13', 'O-15'],
        },
      }),
      SECRETS,
    );
    const parsed = parse(result.xml);
    const scheme =
      '/cn:CreditNote/cac:AccountingCustomerParty/cac:Party/cac:PartyTaxScheme';
    expect(str(`${scheme}/cbc:TaxLevelCode`, parsed)).toBe('O-13;O-15');
    expect(str(`${scheme}/cbc:CompanyID/@schemeID`, parsed)).toBe('4');
    expect(cudeFromXml(parsed, PIN)).toBe(result.cude);
  });

  it('pone el precio de referencia solo en la línea en cero (NAAW01)', () => {
    const lines = '/cn:CreditNote/cac:CreditNoteLine';
    expect(count(`${lines}/cac:PricingReference`, doc)).toBe(1);
    const reference = `${lines}[3]/cac:PricingReference/cac:AlternativeConditionPrice`;
    expect(str(`${reference}/cbc:PriceAmount`, doc)).toBe('100.000000');
    expect(str(`${reference}/cbc:PriceTypeCode`, doc)).toBe('1');
  });

  it('la base imponible cumple NAAU04 literal: las bolsas no suman unidades', () => {
    const lines = '/cn:CreditNote/cac:CreditNoteLine';
    const total = str(
      '/cn:CreditNote/cac:LegalMonetaryTotal/cbc:TaxExclusiveAmount',
      doc,
    );
    // La tabla del anexo suma el primer TaxTotal de cada línea; la validación,
    // todos. Sin las unidades de las bolsas, las dos lecturas coinciden.
    for (const taxes of ['cac:TaxTotal[1]', 'cac:TaxTotal']) {
      const base = str(
        `sum(${lines}/${taxes}/cac:TaxSubtotal/cbc:TaxableAmount)`,
        doc,
      );
      expect(Number(base).toFixed(2)).toBe(total);
    }
    const bags = `${lines}[3]/cac:TaxTotal/cac:TaxSubtotal`;
    expect(count(`${bags}/cbc:TaxableAmount`, doc)).toBe(0);
    expect(str(`${bags}/cbc:TaxAmount`, doc)).toBe('150.00');
    expect(str(`${bags}/cbc:PerUnitAmount`, doc)).toBe('75.00');
    // En el resumen sí van las unidades: NAAS05 las exige.
    expect(
      str(
        "/cn:CreditNote/cac:TaxTotal/cac:TaxSubtotal[cac:TaxCategory/cac:TaxScheme/cbc:ID='22']/cbc:TaxableAmount",
        doc,
      ),
    ).toBe('2.0000');
  });

  it('el QR lleva los campos de la nota y la URL de sts:QRCode, que apunta al tiquete (NAAB36)', () => {
    const url = str('//sts:DianExtensions/sts:QRCode', doc);
    expect(url).toBe(
      `https://catalogo-vpfe-hab.dian.gov.co/document/searchqr?documentkey=${NOTE.original.cude}`,
    );
    expect(note.qrText.split('\n')).toEqual([
      'NumFac: NA15',
      'FecFac: 2026-12-29',
      'HorFac: 08:05:09-05:00',
      'NitFac: 900123456',
      `DocAdq: ${FINAL_CONSUMER_ID}`,
      'ValFac: 17701.68',
      'ValIva: 1473.32',
      'ValOtroIm: 150.00',
      'ValTolFac: 19325.00',
      `CUDE: ${note.cude}`,
      url,
    ]);
  });

  it('es determinista y no contiene el secreto', () => {
    expect(buildPosAdjustmentNote(NOTE, SECRETS).xml).toBe(note.xml);
    expect(note.xml).not.toContain(PIN);
    expect(note.qrText).not.toContain(PIN);
  });

  it('usa cudeKey para el CUDE y softwarePin para la huella', () => {
    const key = 'claveTecnicaDelRango42';
    const result = buildPosAdjustmentNote(NOTE, {
      softwarePin: SECRETS.softwarePin,
      cudeKey: FiscalSecret.softwarePin(key),
    });
    const parsed = parse(result.xml);
    expect(cudeFromXml(parsed, key)).toBe(result.cude);
    expect(str('//sts:SoftwareSecurityCode', parsed)).toBe(
      str('//sts:SoftwareSecurityCode', doc),
    );
  });
});

describe('buildPosAdjustmentNote: rechazos', () => {
  const codeOf = (patch: Partial<PosAdjustmentNoteDocument>) =>
    fiscalError(() => buildPosAdjustmentNote(withNote(patch), SECRETS)).code;

  it('rechaza una nota sin tiquete, o con uno posterior (NABG01, NABG06)', () => {
    expect(codeOf({ original: null as unknown as typeof NOTE.original })).toBe(
      'INVALID_REFERENCE',
    );
    expect(
      codeOf({
        original: {
          ...NOTE.original,
          issuedAt: new Date('2026-12-30T15:00:00Z'),
        },
      }),
    ).toBe('INVALID_REFERENCE');
  });

  it('acepta el tiquete del mismo día aunque su hora sea posterior (otro reloj)', () => {
    const original = {
      ...NOTE.original,
      issuedAt: new Date(NOTE.issuedAt.getTime() + 120_000),
    };
    expect(() =>
      buildPosAdjustmentNote(withNote({ original }), SECRETS),
    ).not.toThrow();
  });

  it('compara las fechas en hora de Colombia, no en UTC', () => {
    // 23:30 del 29 en Colombia es ya el 30 en UTC.
    const original = {
      ...NOTE.original,
      issuedAt: new Date('2026-12-30T04:30:00Z'),
    };
    expect(() =>
      buildPosAdjustmentNote(withNote({ original }), SECRETS),
    ).not.toThrow();
  });

  it('rechaza un CUDE o un número de tiquete con mal formato', () => {
    expect(codeOf({ original: { ...NOTE.original, cude: 'ABC' } })).toBe(
      'INVALID_CUDE',
    );
    expect(
      codeOf({ original: { ...NOTE.original, documentNumber: 'POS-1001' } }),
    ).toBe('INVALID_DOCUMENT_NUMBER');
  });

  it('rechaza un concepto desconocido o una explicación de menos de 20 caracteres', () => {
    expect(
      codeOf({ correction: { ...NOTE.correction, code: '6' as '5' } }),
    ).toBe('INVALID_CODE');
    expect(
      codeOf({ correction: undefined as unknown as typeof NOTE.correction }),
    ).toBe('INVALID_CODE');
    expect(
      codeOf({ correction: { code: '1', description: 'Producto dañado' } }),
    ).toBe('INVALID_TEXT');
    expect(codeOf({ notes: ['Muy corta'] })).toBe('INVALID_TEXT');
  });

  it('rechaza un consecutivo con ceros a la izquierda o un prefijo largo', () => {
    expect(codeOf({ number: '015' })).toBe('INVALID_NUMBERING');
    expect(codeOf({ prefix: 'NOTAS' })).toBe('INVALID_CODE');
  });

  it('rechaza una línea en cero sin precio de referencia, o con uno que no va (NAAW01, NAAW03)', () => {
    const [soda, coffee, bags] = NOTE.lines;
    expect(codeOf({ lines: [soda, coffee, BAGS] })).toBe('INVALID_LINE');
    expect(
      codeOf({ lines: [soda, coffee, { ...bags, referencePrice: '0' }] }),
    ).toBe('INVALID_LINE');
    expect(
      codeOf({ lines: [{ ...soda, referencePrice: '100' }, coffee, bags] }),
    ).toBe('INVALID_LINE');
  });

  it('rechaza una línea sin código (NAAZ09), cantidades negativas y notas sin líneas', () => {
    const noCode = { ...RICE, sellerCode: undefined };
    expect(codeOf({ lines: [noCode] })).toBe('INVALID_LINE');
    expect(codeOf({ lines: [{ ...SODA, quantity: '-1' }] })).toBe(
      'INVALID_LINE',
    );
    expect(codeOf({ lines: [] })).toBe('INVALID_LINE');
  });

  it('aplica las mismas reglas de montos que el tiquete', () => {
    expect(
      codeOf({ totals: { ...NOTE.totals, payableAmount: '20000.00' } }),
    ).toBe('INCONSISTENT_TOTALS');
    const [soda, , bags] = NOTE.lines;
    const badTax = {
      ...COFFEE,
      taxes: [{ ...COFFEE.taxes[0], taxAmount: '700' }],
    };
    expect(codeOf({ lines: [soda, badTax, bags] })).toBe('INVALID_TAX');
  });

  it('exige las responsabilidades de un comprador con NIT, sin repetir ni mezclar R-99-PN', () => {
    const buyer = {
      idType: '31',
      id: '860002964',
      name: 'Cliente Empresa S.A.',
      personType: 'legal',
    } as const;
    expect(codeOf({ buyer })).toBe('INVALID_CODE');
    for (const taxLevelCodes of [
      ['O-13', 'O-13'],
      ['O-13', 'R-99-PN'],
    ] as const) {
      expect(codeOf({ buyer: { ...buyer, taxLevelCodes } })).toBe(
        'INVALID_CODE',
      );
    }
  });

  it('exige los secretos y una responsabilidad válida del comprador', () => {
    expect(
      fiscalError(() =>
        buildPosAdjustmentNote(NOTE, {} as unknown as typeof SECRETS),
      ).code,
    ).toBe('INVALID_SOFTWARE_CREDENTIAL');
    const buyer = {
      idType: '13',
      id: '79123456',
      name: 'Cliente',
      personType: 'natural',
      taxLevelCodes: ['O-99' as 'O-13'],
    } as const;
    expect(codeOf({ buyer })).toBe('INVALID_CODE');
  });
});
