/** Datos de prueba de los documentos del POS: un minimercado en Bogotá. */
import { FiscalSecret } from '../lib/fiscal-secret';
import type { PosAdjustmentNoteDocument } from '../lib/pos-adjustment-note-types';
import type { PosTicketSecrets } from '../lib/pos-ticket';
import type { PosLine, PosTicketDocument } from '../lib/pos-ticket-types';

export const PIN = 'PIN75315xyz';
export const SECRETS: PosTicketSecrets = {
  softwarePin: FiscalSecret.softwarePin(PIN),
  cudeKey: FiscalSecret.softwarePin(PIN),
};

export const BOGOTA = {
  municipalityCode: '11001',
  cityName: 'Bogotá, D.C.',
  departmentCode: '11',
  departmentName: 'Bogotá',
  addressLine: 'Calle 45 # 13-20',
  postalZone: '110311',
};

/** Gaseosa con IVA 19 %: precio sin IVA y código de barras. */
export const SODA: PosLine = {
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
export const RICE: PosLine = {
  quantity: '3',
  unitCode: '94',
  description: 'Arroz 1 kg',
  sellerCode: 'ARR-1',
  unitPrice: '3500',
  lineExtensionAmount: '10500.00',
  taxes: [],
};
/** Café con IVA 5 % y descuento del 10 % en la línea. */
export const COFFEE: PosLine = {
  quantity: '1',
  unitCode: '94',
  description: 'Café molido 500 g',
  sellerCode: 'CAF-500',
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
export const BAGS: PosLine = {
  quantity: '2',
  unitCode: '94',
  description: 'Bolsa plástica',
  sellerCode: 'BOLSA',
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
export const TICKET: PosTicketDocument = {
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

/**
 * Nota de ajuste: el cliente devuelve una gaseosa, el café y las bolsas del
 * tiquete `TICKET` al día siguiente.
 */
export const NOTE: PosAdjustmentNoteDocument = {
  environment: 'testing',
  // 08:05:09 en Colombia.
  issuedAt: new Date('2026-12-29T13:05:09.900Z'),
  prefix: 'NA',
  number: '15',
  original: {
    documentNumber: 'POS1001',
    cude: 'ab'.repeat(48),
    issuedAt: TICKET.issuedAt,
  },
  correction: {
    code: '1',
    description: 'El cliente devuelve productos en mal estado',
  },
  software: TICKET.software,
  issuer: TICKET.issuer,
  payments: [{ meansCode: '10' }],
  lines: [
    {
      ...SODA,
      quantity: '1',
      lineExtensionAmount: '4201.68',
      taxes: [
        {
          kind: 'percent',
          schemeId: '01',
          percent: '19',
          taxableAmount: '4201.68',
          taxAmount: '798.32',
        },
      ],
    },
    COFFEE,
    { ...BAGS, referencePrice: '100' },
  ],
  taxSubtotals: [
    {
      kind: 'percent',
      schemeId: '01',
      percent: '19',
      taxableAmount: '4201.68',
      taxAmount: '798.32',
    },
    ...TICKET.taxSubtotals.slice(1),
  ],
  totals: {
    lineExtensionAmount: '17701.68',
    taxExclusiveAmount: '17701.68',
    taxInclusiveAmount: '19325.00',
    payableAmount: '19325.00',
  },
};
