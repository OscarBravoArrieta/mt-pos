import { DOMParser } from '@xmldom/xmldom';
import { createHash } from 'node:crypto';
import * as xpath from 'xpath';
import { FINAL_CONSUMER_ID } from './cude';
import { FiscalError } from './fiscal-error';
import { FiscalSecret } from './fiscal-secret';
import { buildPosTicket, type PosTicketSecrets } from './pos-ticket';
import type { PosLine, PosTicketDocument } from './pos-ticket-types';

// Implementación independiente (OpenSSL de Node) para contrastar el CUDE.
const nodeSha384 = (value: string) =>
  createHash('sha384').update(value, 'utf8').digest('hex');

const PIN = 'PIN75315xyz';
const SECRETS: PosTicketSecrets = {
  softwarePin: FiscalSecret.softwarePin(PIN),
  cudeKey: FiscalSecret.softwarePin(PIN),
};

const BOGOTA = {
  municipalityCode: '11001',
  cityName: 'Bogotá, D.C.',
  departmentCode: '11',
  departmentName: 'Bogotá',
  addressLine: 'Calle 45 # 13-20',
  postalZone: '110311',
};

/** Gaseosa con IVA 19 %: precio sin IVA y código de barras. */
const SODA: PosLine = {
  quantity: '2',
  unitCode: '94',
  description: 'Gaseosa 1.5 L',
  sellerCode: 'GAS-15',
  gtin: '7702004003508',
  unitPrice: '4201.68',
  lineExtensionAmount: '8403.36',
  taxes: [
    {
      kind: 'percent',
      schemeId: '01',
      percent: '19',
      taxableAmount: '8403.36',
      taxAmount: '1596.64',
    },
  ],
};
/** Arroz excluido: sin impuestos. */
const RICE: PosLine = {
  quantity: '3',
  unitCode: '94',
  description: 'Arroz 1 kg',
  unitPrice: '3500',
  lineExtensionAmount: '10500.00',
  taxes: [],
};
/** Café con IVA 5 % y descuento del 10 % en la línea. */
const COFFEE: PosLine = {
  quantity: '1',
  unitCode: '94',
  description: 'Café molido 500 g',
  unitPrice: '15000',
  lineExtensionAmount: '13500',
  discount: {
    amount: '1500',
    baseAmount: '15000',
    percent: '10',
    reason: 'Promoción',
  },
  taxes: [
    {
      kind: 'percent',
      schemeId: '01',
      percent: '5',
      taxableAmount: '13500',
      taxAmount: '675',
    },
  ],
};
/** Bolsas: INC por unidad (22), sin precio. El valor por unidad es un dato. */
const BAGS: PosLine = {
  quantity: '2',
  unitCode: '94',
  description: 'Bolsa plástica',
  unitPrice: '0',
  lineExtensionAmount: '0',
  taxes: [
    {
      kind: 'perUnit',
      schemeId: '22',
      perUnitAmount: '75',
      baseUnitMeasure: { quantity: '1', unitCode: '94' },
      taxableAmount: '2',
      taxAmount: '150',
    },
  ],
};

/** Tiquete del piloto: minimercado en Bogotá, consumidor final, pruebas. */
const TICKET: PosTicketDocument = {
  environment: 'testing',
  // 10:30:00 en Colombia.
  issuedAt: new Date('2026-12-28T15:30:00.250Z'),
  number: '1001',
  numbering: {
    authorizationNumber: '18760000001',
    startDate: '2026-01-01',
    endDate: '2027-12-31',
    prefix: 'POS',
    from: '1',
    to: '1000000',
  },
  software: {
    providerNit: '900111222',
    softwareId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
    manufacturer: {
      name: 'Ana María Pérez',
      companyName: 'Marjo Technology S.A.S.',
      softwareName: 'mt-pos',
    },
  },
  issuer: {
    nit: '900123456',
    personType: 'legal',
    legalName: 'Minimercado La Esquina S.A.S.',
    tradeName: 'La Esquina',
    taxLevelCodes: ['R-99-PN'],
    taxScheme: '01',
    physicalAddress: BOGOTA,
    fiscalAddress: BOGOTA,
    commercialRegistration: '01234567',
    email: 'facturas@laesquina.co',
  },
  cashRegister: {
    plate: 'CAJA-01',
    location: 'Entrada principal',
    cashier: 'Luis Gómez',
    type: 'Escritorio',
    saleCode: '0194f2a0-7c1e-7b3a-9d2e-5f6a7b8c9d0e',
  },
  payments: [{ meansCode: '10' }],
  lines: [SODA, RICE, COFFEE, BAGS],
  taxSubtotals: [
    {
      kind: 'percent',
      schemeId: '01',
      percent: '19.00',
      taxableAmount: '8403.36',
      taxAmount: '1596.64',
    },
    {
      kind: 'percent',
      schemeId: '01',
      percent: '5.00',
      taxableAmount: '13500.00',
      taxAmount: '675.00',
    },
    {
      kind: 'perUnit',
      schemeId: '22',
      perUnitAmount: '75',
      baseUnitMeasure: { quantity: '1', unitCode: '94' },
      taxableAmount: '2',
      taxAmount: '150',
    },
  ],
  totals: {
    lineExtensionAmount: '32403.36',
    taxExclusiveAmount: '21903.36',
    taxInclusiveAmount: '34825.00',
    payableAmount: '34825.00',
  },
};

// --- Lectura del XML con las XPath del anexo ----------------------------------

const NS = {
  inv: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
  cac: 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
  cbc: 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
  ext: 'urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2',
  sts: 'dian:gov:co:facturaelectronica:Structures-2-1',
};
const select = xpath.useNamespaces(NS);

function parse(xml: string): Node {
  // xmldom y xpath tipan el DOM por separado: límite con librerías externas.
  return new DOMParser().parseFromString(xml, 'text/xml') as unknown as Node;
}
const str = (expr: string, doc: Node) => String(select(`string(${expr})`, doc));
const count = (expr: string, doc: Node) =>
  Number(select(`count(${expr})`, doc));
const nodes = (expr: string, doc: Node) => select(expr, doc) as Node[];

/** Valor de `TaxTotal/TaxAmount` del tributo, o 0.00 (§14.1.4). */
const taxOf = (doc: Node, id: string) =>
  str(
    `/inv:Invoice/cac:TaxTotal[cac:TaxSubtotal/cac:TaxCategory/cac:TaxScheme/cbc:ID='${id}']/cbc:TaxAmount`,
    doc,
  ) || '0.00';

/** CUDE recalculado desde el XML con las XPath de §14.1.4 y OpenSSL. */
function cudeFromXml(doc: Node, secret: string): string {
  return nodeSha384(
    [
      str('/inv:Invoice/cbc:ID', doc),
      str('/inv:Invoice/cbc:IssueDate', doc),
      str('/inv:Invoice/cbc:IssueTime', doc),
      str('/inv:Invoice/cac:LegalMonetaryTotal/cbc:LineExtensionAmount', doc),
      '01',
      taxOf(doc, '01'),
      '04',
      taxOf(doc, '04'),
      '03',
      taxOf(doc, '03'),
      str('/inv:Invoice/cac:LegalMonetaryTotal/cbc:PayableAmount', doc),
      str(
        '/inv:Invoice/cac:AccountingSupplierParty/cac:Party/cac:PartyTaxScheme/cbc:CompanyID',
        doc,
      ),
      str(
        '/inv:Invoice/cac:AccountingCustomerParty/cac:Party/cac:PartyTaxScheme/cbc:CompanyID',
        doc,
      ),
      secret,
      str('/inv:Invoice/cbc:ProfileExecutionID', doc),
    ].join(''),
  );
}

function fiscalError(run: () => unknown): FiscalError {
  try {
    run();
  } catch (error) {
    if (error instanceof FiscalError) return error;
    throw error;
  }
  throw new Error('No lanzó FiscalError');
}

const withTicket = (patch: Partial<PosTicketDocument>): PosTicketDocument => ({
  ...TICKET,
  ...patch,
});

// --- Pruebas ------------------------------------------------------------------

describe('buildPosTicket', () => {
  const ticket = buildPosTicket(TICKET, SECRETS);
  const doc = parse(ticket.xml);

  it('el CUDE recalculado desde el XML con las XPath del anexo coincide con cbc:UUID', () => {
    const uuid = str('/inv:Invoice/cbc:UUID', doc);
    expect(uuid).toBe(ticket.cude);
    expect(cudeFromXml(doc, PIN)).toBe(uuid);
    expect(uuid).toMatch(/^[0-9a-f]{96}$/);
  });

  it('arma el encabezado del tiquete POS (§8.2)', () => {
    expect(str('/inv:Invoice/cbc:UBLVersionID', doc)).toBe('UBL 2.1');
    expect(str('/inv:Invoice/cbc:CustomizationID', doc)).toBe('10');
    expect(str('/inv:Invoice/cbc:ProfileID', doc)).toBe(
      'DIAN 2.1: Documento Equivalente POS',
    );
    expect(str('/inv:Invoice/cbc:ProfileExecutionID', doc)).toBe('2');
    expect(str('/inv:Invoice/cbc:ID', doc)).toBe('POS1001');
    expect(str('/inv:Invoice/cbc:UUID/@schemeID', doc)).toBe('2');
    expect(str('/inv:Invoice/cbc:UUID/@schemeName', doc)).toBe('CUDE-SHA384');
    // Sin milisegundos y en hora de Colombia.
    expect(str('/inv:Invoice/cbc:IssueDate', doc)).toBe('2026-12-28');
    expect(str('/inv:Invoice/cbc:IssueTime', doc)).toBe('10:30:00-05:00');
    expect(str('/inv:Invoice/cbc:InvoiceTypeCode', doc)).toBe('20');
    expect(str('/inv:Invoice/cbc:DocumentCurrencyCode', doc)).toBe('COP');
    expect(str('/inv:Invoice/cbc:LineCountNumeric', doc)).toBe('4');
  });

  it('sigue el orden de elementos del XSD de UBL 2.1', () => {
    const children = nodes('/inv:Invoice/*', doc).map(
      (node) => (node as Element).tagName,
    );
    expect(children).toEqual([
      'ext:UBLExtensions',
      'cbc:UBLVersionID',
      'cbc:CustomizationID',
      'cbc:ProfileID',
      'cbc:ProfileExecutionID',
      'cbc:ID',
      'cbc:UUID',
      'cbc:IssueDate',
      'cbc:IssueTime',
      'cbc:InvoiceTypeCode',
      'cbc:DocumentCurrencyCode',
      'cbc:LineCountNumeric',
      'cac:AccountingSupplierParty',
      'cac:AccountingCustomerParty',
      'cac:PaymentMeans',
      'cac:TaxTotal',
      'cac:TaxTotal',
      'cac:LegalMonetaryTotal',
      'cac:InvoiceLine',
      'cac:InvoiceLine',
      'cac:InvoiceLine',
      'cac:InvoiceLine',
    ]);
  });

  it('llena DianExtensions: resolución, proveedor, huella y QR', () => {
    const dian =
      '/inv:Invoice/ext:UBLExtensions/ext:UBLExtension[1]/ext:ExtensionContent/sts:DianExtensions';
    expect(
      str(`${dian}/sts:InvoiceControl/sts:InvoiceAuthorization`, doc),
    ).toBe('18760000001');
    expect(
      str(
        `${dian}/sts:InvoiceControl/sts:AuthorizationPeriod/cbc:StartDate`,
        doc,
      ),
    ).toBe('2026-01-01');
    expect(
      str(`${dian}/sts:InvoiceControl/sts:AuthorizedInvoices/sts:Prefix`, doc),
    ).toBe('POS');
    expect(
      str(`${dian}/sts:InvoiceControl/sts:AuthorizedInvoices/sts:To`, doc),
    ).toBe('1000000');
    expect(str(`${dian}/sts:InvoiceSource/cbc:IdentificationCode`, doc)).toBe(
      'CO',
    );
    expect(str(`${dian}/sts:SoftwareProvider/sts:ProviderID`, doc)).toBe(
      '900111222',
    );
    expect(
      str(`${dian}/sts:SoftwareProvider/sts:ProviderID/@schemeName`, doc),
    ).toBe('31');
    // §14.5: SHA-384(Id Software + Pin + NroDocumento).
    expect(str(`${dian}/sts:SoftwareSecurityCode`, doc)).toBe(
      nodeSha384('a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d' + PIN + 'POS1001'),
    );
    // NIT de la DIAN con su DV 4 (DEAB34).
    expect(
      str(`${dian}/sts:AuthorizationProvider/sts:AuthorizationProviderID`, doc),
    ).toBe('800197268');
    expect(
      str(
        `${dian}/sts:AuthorizationProvider/sts:AuthorizationProviderID/@schemeID`,
        doc,
      ),
    ).toBe('4');
    expect(str(`${dian}/sts:QRCode`, doc)).toBe(
      `https://catalogo-vpfe-hab.dian.gov.co/document/searchqr?documentkey=${ticket.cude}`,
    );
  });

  it('incluye el fabricante, la caja y un UBLExtension vacío para la firma', () => {
    const ext = '/inv:Invoice/ext:UBLExtensions/ext:UBLExtension';
    expect(count(ext, doc)).toBe(4);
    const values = (path: string) =>
      nodes(`${path}/*`, doc).map((node) => node.textContent);
    expect(
      values(
        `${ext}[2]/ext:ExtensionContent/inv:FabricanteSoftware/inv:InformacionDelFabricanteDelSoftware`,
      ),
    ).toEqual([
      'NombreApellido',
      'Ana María Pérez',
      'RazonSocial',
      'Marjo Technology S.A.S.',
      'NombreSoftware',
      'mt-pos',
    ]);
    expect(
      values(
        `${ext}[3]/ext:ExtensionContent/inv:PuntoVenta/inv:InformacionCajaVenta`,
      ),
    ).toEqual([
      'PlacaCaja',
      'CAJA-01',
      'UbicaciónCaja',
      'Entrada principal',
      'Cajero',
      'Luis Gómez',
      'TipoCaja',
      'Escritorio',
      'CódigoVenta',
      '0194f2a0-7c1e-7b3a-9d2e-5f6a7b8c9d0e',
      'SubTotal',
      '32403.36',
    ]);
    expect(count(`${ext}[4]/ext:ExtensionContent/*`, doc)).toBe(0);
  });

  it('informa el emisor con DV, responsabilidades y direcciones DANE', () => {
    const party = '/inv:Invoice/cac:AccountingSupplierParty';
    expect(str(`${party}/cbc:AdditionalAccountID`, doc)).toBe('1');
    expect(str(`${party}/cac:Party/cac:PartyName/cbc:Name`, doc)).toBe(
      'La Esquina',
    );
    expect(
      str(`${party}/cac:Party/cac:PhysicalLocation/cac:Address/cbc:ID`, doc),
    ).toBe('11001');
    expect(
      str(`${party}/cac:Party/cac:PartyTaxScheme/cbc:CompanyID/@schemeID`, doc),
    ).toBe('8');
    expect(
      str(`${party}/cac:Party/cac:PartyTaxScheme/cbc:TaxLevelCode`, doc),
    ).toBe('R-99-PN');
    expect(
      str(`${party}/cac:Party/cac:PartyTaxScheme/cac:TaxScheme/cbc:Name`, doc),
    ).toBe('IVA');
    // DEAJ: el prefijo del punto de venta es igual a sts:Prefix.
    expect(
      str(
        `${party}/cac:Party/cac:PartyLegalEntity/cac:CorporateRegistrationScheme/cbc:ID`,
        doc,
      ),
    ).toBe('POS');
  });

  it('informa al consumidor final cuando no hay comprador (§8.2)', () => {
    const party = '/inv:Invoice/cac:AccountingCustomerParty/cac:Party';
    expect(
      str(
        '/inv:Invoice/cac:AccountingCustomerParty/cbc:AdditionalAccountID',
        doc,
      ),
    ).toBe('2');
    expect(str(`${party}/cac:PartyIdentification/cbc:ID`, doc)).toBe(
      FINAL_CONSUMER_ID,
    );
    expect(
      str(`${party}/cac:PartyIdentification/cbc:ID/@schemeName`, doc),
    ).toBe('13');
    expect(str(`${party}/cac:PartyName/cbc:Name`, doc)).toBe(
      'Consumidor Final',
    );
    expect(str(`${party}/cac:PartyTaxScheme/cbc:CompanyID`, doc)).toBe(
      FINAL_CONSUMER_ID,
    );
    expect(
      count(`${party}/cac:PartyTaxScheme/cbc:CompanyID/@schemeID`, doc),
    ).toBe(0);
    expect(str(`${party}/cac:PartyTaxScheme/cac:TaxScheme/cbc:ID`, doc)).toBe(
      'ZZ',
    );
    expect(str(`${party}/cac:PartyTaxScheme/cac:TaxScheme/cbc:Name`, doc)).toBe(
      'No aplica',
    );
    expect(count(`${party}/cac:Contact`, doc)).toBe(1);
  });

  it('agrupa los tributos: un TaxTotal por tributo y un subtotal por tarifa', () => {
    const iva =
      "/inv:Invoice/cac:TaxTotal[cac:TaxSubtotal/cac:TaxCategory/cac:TaxScheme/cbc:ID='01']";
    expect(str(`${iva}/cbc:TaxAmount`, doc)).toBe('2271.64');
    expect(count(`${iva}/cac:TaxSubtotal`, doc)).toBe(2);
    expect(
      str(`${iva}/cac:TaxSubtotal[1]/cac:TaxCategory/cbc:Percent`, doc),
    ).toBe('19.00');
    const bags =
      "/inv:Invoice/cac:TaxTotal[cac:TaxSubtotal/cac:TaxCategory/cac:TaxScheme/cbc:ID='22']";
    expect(str(`${bags}/cbc:TaxAmount`, doc)).toBe('150.00');
    expect(str(`${bags}/cac:TaxSubtotal/cbc:PerUnitAmount`, doc)).toBe('75.00');
    expect(
      str(`${bags}/cac:TaxSubtotal/cbc:BaseUnitMeasure/@unitCode`, doc),
    ).toBe('94');
    expect(
      str(
        `${bags}/cac:TaxSubtotal/cac:TaxCategory/cac:TaxScheme/cbc:Name`,
        doc,
      ),
    ).toBe('INC Bolsas');
    expect(
      str('/inv:Invoice/cac:TaxTotal[1]/cbc:TaxAmount/@currencyID', doc),
    ).toBe('COP');
  });

  it('numera las líneas y arma descuento, GTIN y precio', () => {
    const ids = nodes('/inv:Invoice/cac:InvoiceLine/cbc:ID', doc).map(
      (node) => node.textContent,
    );
    expect(ids).toEqual(['1', '2', '3', '4']);
    const soda = '/inv:Invoice/cac:InvoiceLine[1]';
    expect(
      str(`${soda}/cac:Item/cac:StandardItemIdentification/cbc:ID`, doc),
    ).toBe('07702004003508');
    expect(
      str(
        `${soda}/cac:Item/cac:StandardItemIdentification/cbc:ID/@schemeID`,
        doc,
      ),
    ).toBe('010');
    expect(str(`${soda}/cac:Price/cbc:BaseQuantity`, doc)).toBe('2.0000');
    const rice = '/inv:Invoice/cac:InvoiceLine[2]';
    expect(count(`${rice}/cac:TaxTotal`, doc)).toBe(0);
    const coffee = '/inv:Invoice/cac:InvoiceLine[3]';
    expect(str(`${coffee}/cac:AllowanceCharge/cbc:ChargeIndicator`, doc)).toBe(
      'false',
    );
    expect(
      str(`${coffee}/cac:AllowanceCharge/cbc:MultiplierFactorNumeric`, doc),
    ).toBe('10.00');
    expect(str(`${coffee}/cac:AllowanceCharge/cbc:Amount`, doc)).toBe(
      '1500.00',
    );
    expect(str(`${coffee}/cbc:LineExtensionAmount`, doc)).toBe('13500.00');
  });

  it('el QR lleva los campos de §14.3 leídos del XML y la URL de consulta', () => {
    const other = Number(
      str(
        'sum(/inv:Invoice/cac:TaxTotal[cac:TaxSubtotal/cac:TaxCategory/cac:TaxScheme/cbc:ID != "01"]/cbc:TaxAmount)',
        doc,
      ),
    ).toFixed(2);
    expect(ticket.qrText.split('\n')).toEqual([
      `NumFac: ${str('/inv:Invoice/cbc:ID', doc)}`,
      `FecFac: ${str('/inv:Invoice/cbc:IssueDate', doc)}`,
      `HorFac: ${str('/inv:Invoice/cbc:IssueTime', doc)}`,
      `NitFac: ${str('/inv:Invoice/cac:AccountingSupplierParty/cac:Party/cac:PartyTaxScheme/cbc:CompanyID', doc)}`,
      `DocAdq: ${str('/inv:Invoice/cac:AccountingCustomerParty/cac:Party/cac:PartyTaxScheme/cbc:CompanyID', doc)}`,
      `ValFac: ${str('/inv:Invoice/cac:LegalMonetaryTotal/cbc:LineExtensionAmount', doc)}`,
      `ValIva: ${taxOf(doc, '01')}`,
      `ValOtroIm: ${other}`,
      `ValTolFac: ${str('/inv:Invoice/cac:LegalMonetaryTotal/cbc:PayableAmount', doc)}`,
      `CUDE: ${ticket.cude}`,
      str(
        '/inv:Invoice/ext:UBLExtensions/ext:UBLExtension[1]/ext:ExtensionContent/sts:DianExtensions/sts:QRCode',
        doc,
      ),
    ]);
    expect(other).toBe('150.00');
  });

  it('es determinista: el mismo documento da el mismo XML', () => {
    expect(buildPosTicket(TICKET, SECRETS).xml).toBe(ticket.xml);
  });

  it('el XML no contiene el secreto', () => {
    expect(ticket.xml).not.toContain(PIN);
    expect(ticket.qrText).not.toContain(PIN);
  });

  it('usa cudeKey para el CUDE y softwarePin para la huella', () => {
    const technicalKey = 'claveTecnicaDelRango42';
    const result = buildPosTicket(TICKET, {
      softwarePin: FiscalSecret.softwarePin(PIN),
      cudeKey: FiscalSecret.softwarePin(technicalKey),
    });
    const parsed = parse(result.xml);
    expect(cudeFromXml(parsed, technicalKey)).toBe(result.cude);
    expect(result.cude).not.toBe(ticket.cude);
    expect(str('//sts:SoftwareSecurityCode', parsed)).toBe(
      str('//sts:SoftwareSecurityCode', doc),
    );
  });

  it('escapa los textos: & y < no rompen el XML', () => {
    const result = buildPosTicket(
      withTicket({
        lines: [{ ...RICE, description: 'Arroz <Premium> & Cía' }],
        taxSubtotals: [],
        totals: {
          lineExtensionAmount: '10500',
          taxExclusiveAmount: '0',
          taxInclusiveAmount: '10500',
          payableAmount: '10500',
        },
      }),
      SECRETS,
    );
    const parsed = parse(result.xml);
    expect(str('//cac:InvoiceLine/cac:Item/cbc:Description', parsed)).toBe(
      'Arroz <Premium> & Cía',
    );
    expect(cudeFromXml(parsed, PIN)).toBe(result.cude);
  });

  it('con comprador identificado por NIT usa su número en el CUDE y su DV', () => {
    const result = buildPosTicket(
      withTicket({
        buyer: {
          idType: '31',
          id: '860002964',
          name: 'Cliente Empresa S.A.',
          personType: 'legal',
          email: 'compras@cliente.co',
        },
      }),
      SECRETS,
    );
    const parsed = parse(result.xml);
    const party = '/inv:Invoice/cac:AccountingCustomerParty/cac:Party';
    expect(
      str(`${party}/cac:PartyIdentification/cbc:ID/@schemeName`, parsed),
    ).toBe('31');
    expect(
      str(`${party}/cac:PartyIdentification/cbc:ID/@schemeID`, parsed),
    ).toBe('4');
    expect(str(`${party}/cac:Contact/cbc:ElectronicMail`, parsed)).toBe(
      'compras@cliente.co',
    );
    expect(
      str(
        '/inv:Invoice/cac:AccountingCustomerParty/cbc:AdditionalAccountID',
        parsed,
      ),
    ).toBe('1');
    expect(cudeFromXml(parsed, PIN)).toBe(result.cude);
    expect(result.qrText).toContain('DocAdq: 860002964');
  });
});

describe('buildPosTicket: rechazos antes de imprimir', () => {
  const build = (doc: PosTicketDocument) => () => buildPosTicket(doc, SECRETS);

  it('rechaza un impuesto que no corresponde a base × tarifa (DEAX07)', () => {
    const lines = [
      { ...SODA, taxes: [{ ...SODA.taxes[0], taxAmount: '1598.64' }] },
      RICE,
      COFFEE,
      BAGS,
    ];
    expect(fiscalError(build(withTicket({ lines }))).code).toBe('INVALID_TAX');
  });

  it('tolera el centavo de redondeo por línea, como el round() de la DIAN', () => {
    // 8403.36 × 19 % = 1596.6384; 1596.63 también redondea a 1597.
    const lines = [
      { ...SODA, taxes: [{ ...SODA.taxes[0], taxAmount: '1596.63' }] },
      RICE,
      COFFEE,
      BAGS,
    ];
    const taxSubtotals = [
      { ...TICKET.taxSubtotals[0], taxAmount: '1596.63' },
      ...TICKET.taxSubtotals.slice(1),
    ];
    const totals = {
      ...TICKET.totals,
      taxInclusiveAmount: '34824.99',
      payableAmount: '34824.99',
    };
    expect(() =>
      buildPosTicket(withTicket({ lines, taxSubtotals, totals }), SECRETS),
    ).not.toThrow();
  });

  it('rechaza una línea que no es precio × cantidad − descuento (DEAV06)', () => {
    const lines = [
      SODA,
      { ...RICE, lineExtensionAmount: '11500' },
      COFFEE,
      BAGS,
    ];
    expect(fiscalError(build(withTicket({ lines }))).code).toBe('INVALID_LINE');
  });

  it('rechaza un resumen de tributos que no es la suma de las líneas', () => {
    const taxSubtotals = [
      { ...TICKET.taxSubtotals[0], taxableAmount: '8403.37' },
      ...TICKET.taxSubtotals.slice(1),
    ];
    expect(fiscalError(build(withTicket({ taxSubtotals }))).code).toBe(
      'INCONSISTENT_TOTALS',
    );
  });

  it('rechaza un resumen al que le falta un tributo de las líneas', () => {
    const taxSubtotals = TICKET.taxSubtotals.slice(0, 2);
    expect(fiscalError(build(withTicket({ taxSubtotals }))).code).toBe(
      'INCONSISTENT_TOTALS',
    );
  });

  it('rechaza totales que no cuadran (DEAU02, DEAU04, DEAU06, DEAU14)', () => {
    for (const totals of [
      { ...TICKET.totals, lineExtensionAmount: '32403.35' },
      { ...TICKET.totals, taxExclusiveAmount: '32403.36' },
      { ...TICKET.totals, taxInclusiveAmount: '34900.00' },
      { ...TICKET.totals, payableAmount: '35000.00' },
    ]) {
      expect(fiscalError(build(withTicket({ totals }))).code).toBe(
        'INCONSISTENT_TOTALS',
      );
    }
  });

  it('rechaza el mismo tributo y tarifa dos veces en una línea', () => {
    const lines = [
      { ...SODA, taxes: [SODA.taxes[0], SODA.taxes[0]] },
      RICE,
      COFFEE,
      BAGS,
    ];
    expect(fiscalError(build(withTicket({ lines }))).code).toBe('INVALID_TAX');
  });

  it('rechaza los tributos que aún no se soportan: ICA (03), IBUA (34), retenciones', () => {
    for (const schemeId of ['03', '34', '05', 'ZZ']) {
      const lines = [{ ...SODA, taxes: [{ ...SODA.taxes[0], schemeId }] }];
      expect(fiscalError(build(withTicket({ lines }))).code).toBe(
        'UNSUPPORTED_TAX',
      );
    }
  });

  it('rechaza un comprador alfanumérico sin repetir su número (hallazgo 4)', () => {
    const error = fiscalError(
      build(
        withTicket({
          buyer: {
            idType: '41',
            id: 'AB123456',
            name: 'Turista',
            personType: 'natural',
          },
        }),
      ),
    );
    expect(error.code).toBe('INVALID_IDENTIFICATION');
    expect(error.message).not.toContain('AB123456');
  });

  it('rechaza el consumidor final escrito como comprador', () => {
    const buyer = {
      idType: '13' as const,
      id: FINAL_CONSUMER_ID,
      name: 'X',
      personType: 'natural' as const,
    };
    expect(fiscalError(build(withTicket({ buyer }))).code).toBe(
      'INVALID_IDENTIFICATION',
    );
  });

  it('rechaza un consecutivo fuera del rango o una resolución vencida', () => {
    expect(fiscalError(build(withTicket({ number: '1000001' }))).code).toBe(
      'INVALID_NUMBERING',
    );
    expect(fiscalError(build(withTicket({ number: '0' }))).code).toBe(
      'INVALID_NUMBERING',
    );
    const numbering = { ...TICKET.numbering, endDate: '2026-12-27' };
    expect(fiscalError(build(withTicket({ numbering }))).code).toBe(
      'INVALID_NUMBERING',
    );
  });

  it('rechaza un tiquete sin líneas o sin medio de pago, o con un medio desconocido', () => {
    expect(fiscalError(build(withTicket({ lines: [] }))).code).toBe(
      'INVALID_LINE',
    );
    expect(fiscalError(build(withTicket({ payments: [] }))).code).toBe(
      'INVALID_CODE',
    );
    expect(
      fiscalError(build(withTicket({ payments: [{ meansCode: '99' }] }))).code,
    ).toBe('INVALID_CODE');
  });

  it('rechaza caracteres de control en un texto', () => {
    const lines = [
      { ...SODA, description: 'Gaseosa\u0007' },
      RICE,
      COFFEE,
      BAGS,
    ];
    expect(fiscalError(build(withTicket({ lines }))).code).toBe('INVALID_TEXT');
  });

  it('rechaza montos como number y con más de dos decimales', () => {
    const asNumber = {
      ...TICKET.totals,
      payableAmount: 34825 as unknown as string,
    };
    expect(fiscalError(build(withTicket({ totals: asNumber }))).code).toBe(
      'INVALID_AMOUNT',
    );
    const threeDecimals = { ...TICKET.totals, payableAmount: '34825.001' };
    expect(fiscalError(build(withTicket({ totals: threeDecimals }))).code).toBe(
      'INVALID_AMOUNT',
    );
  });

  it('documenta el límite de round(): $72 con IVA 19 % incluido se rechaza aunque el motor lo calcule bien', () => {
    // Motor de impuestos: base 72 / 1.19 = 60.5042 → 60.50; IVA round(11.495) = 11.50.
    // DEAX07 compara round(11.50) = 12 con round(60.50 × 19 %) = round(11.495) = 11.
    // Ver docs/specs/fiscal.md §2 y la pregunta 3 de motor-impuestos.md.
    const line: PosLine = {
      quantity: '1',
      unitCode: '94',
      description: 'Producto de $72',
      unitPrice: '60.50',
      lineExtensionAmount: '60.50',
      taxes: [
        {
          kind: 'percent',
          schemeId: '01',
          percent: '19',
          taxableAmount: '60.50',
          taxAmount: '11.50',
        },
      ],
    };
    const doc = withTicket({
      lines: [line],
      taxSubtotals: [line.taxes[0]],
      totals: {
        lineExtensionAmount: '60.50',
        taxExclusiveAmount: '60.50',
        taxInclusiveAmount: '72.00',
        payableAmount: '72.00',
      },
    });
    expect(fiscalError(build(doc)).code).toBe('INVALID_TAX');
  });

  it('acepta las tarifas con 4 decimales del motor (Decimal(9,4)) y rechaza decimales significativos de más', () => {
    const asEngine = TICKET.taxSubtotals.map((row) =>
      row.kind === 'percent'
        ? { ...row, percent: `${row.percent}00` }
        : { ...row, perUnitAmount: '75.0000' },
    );
    const result = buildPosTicket(
      withTicket({ taxSubtotals: asEngine }),
      SECRETS,
    );
    expect(
      str(
        '//cac:TaxTotal/cac:TaxSubtotal[1]/cac:TaxCategory/cbc:Percent',
        parse(result.xml),
      ),
    ).toBe('19.00');
    const significant = [
      { ...TICKET.taxSubtotals[0], percent: '19.0050' },
      ...TICKET.taxSubtotals.slice(1),
    ];
    expect(
      fiscalError(build(withTicket({ taxSubtotals: significant }))).code,
    ).toBe('INVALID_TAX');
  });

  it('rechaza un descuento mayor que su base (DEBE06)', () => {
    const lines = [
      SODA,
      RICE,
      {
        ...COFFEE,
        discount: { percent: '10', amount: '16000', baseAmount: '15000' },
      },
      BAGS,
    ];
    expect(fiscalError(build(withTicket({ lines }))).code).toBe('INVALID_LINE');
  });

  it('rechaza una resolución que empieza después de la emisión (DEAB07)', () => {
    const numbering = { ...TICKET.numbering, startDate: '2026-12-29' };
    expect(fiscalError(build(withTicket({ numbering }))).code).toBe(
      'INVALID_NUMBERING',
    );
  });

  it('rechaza un tributo por unidad mal calculado (DEAX07 por unidad)', () => {
    const lines = [
      SODA,
      RICE,
      COFFEE,
      { ...BAGS, taxes: [{ ...BAGS.taxes[0], taxAmount: '151' }] },
    ];
    expect(fiscalError(build(withTicket({ lines }))).code).toBe('INVALID_TAX');
  });

  it('rechaza una fila del resumen que no tienen las líneas', () => {
    const extra = {
      kind: 'percent' as const,
      schemeId: '04',
      percent: '8',
      taxableAmount: '1000',
      taxAmount: '80',
    };
    expect(
      fiscalError(
        build(withTicket({ taxSubtotals: [...TICKET.taxSubtotals, extra] })),
      ).code,
    ).toBe('INCONSISTENT_TOTALS');
  });

  it('rechaza un tributo con la forma de cálculo equivocada', () => {
    const lines = [{ ...SODA, taxes: [{ ...BAGS.taxes[0], schemeId: '01' }] }];
    expect(fiscalError(build(withTicket({ lines }))).code).toBe('INVALID_TAX');
  });

  it('rechaza ceros a la izquierda en el consecutivo y en el rango (regla 6)', () => {
    expect(fiscalError(build(withTicket({ number: '01001' }))).code).toBe(
      'INVALID_NUMBERING',
    );
    const numbering = { ...TICKET.numbering, from: '0001' };
    expect(fiscalError(build(withTicket({ numbering }))).code).toBe(
      'INVALID_NUMBERING',
    );
  });

  it('no repite el NIT del emisor en el mensaje (puede ser una cédula)', () => {
    const issuer = { ...TICKET.issuer, nit: '79.123.456' };
    const error = fiscalError(build(withTicket({ issuer })));
    expect(error.code).toBe('INVALID_IDENTIFICATION');
    expect(error.message).not.toContain('79.123.456');
  });

  it('trata null como ausente y rechaza con FiscalError lo que no es válido', () => {
    const fromSqlite = withTicket({
      buyer: null as unknown as undefined,
      lines: [
        {
          ...RICE,
          discount: null as unknown as undefined,
          gtin: null as unknown as undefined,
        },
      ],
      taxSubtotals: [],
      totals: {
        lineExtensionAmount: '10500',
        taxExclusiveAmount: '0',
        taxInclusiveAmount: '10500',
        payableAmount: '10500',
      },
    });
    expect(() => buildPosTicket(fromSqlite, SECRETS)).not.toThrow();
    expect(
      fiscalError(build(withTicket({ notes: 'nota' as unknown as string[] })))
        .code,
    ).toBe('INVALID_TEXT');
    const noKey = {
      softwarePin: SECRETS.softwarePin,
    } as unknown as PosTicketSecrets;
    expect(fiscalError(() => buildPosTicket(TICKET, noKey)).code).toBe(
      'INVALID_SOFTWARE_CREDENTIAL',
    );
  });

  it('los errores no exponen el secreto', () => {
    const error = fiscalError(build(withTicket({ number: '1000001' })));
    expect(JSON.stringify(error)).not.toContain(PIN);
    expect(error.message).not.toContain(PIN);
  });
});
