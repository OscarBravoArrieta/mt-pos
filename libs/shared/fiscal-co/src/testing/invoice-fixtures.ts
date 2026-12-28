/** Factura electrónica de prueba: la venta de `TICKET` a una empresa. */
import type { ElectronicInvoiceSecrets } from '../lib/electronic-invoice';
import type { ElectronicInvoiceDocument } from '../lib/electronic-invoice-types';
import { FiscalSecret } from '../lib/fiscal-secret';
import { BAGS, BOGOTA, COFFEE, PIN, RICE, SODA, TICKET } from './pos-fixtures';

export const TECHNICAL_KEY = 'fc8eac422eba16e22ffd8c6f94b3f40a6e38162c';
export const INVOICE_SECRETS: ElectronicInvoiceSecrets = {
  softwarePin: FiscalSecret.softwarePin(PIN),
  technicalKey: FiscalSecret.technicalKey(TECHNICAL_KEY),
};

export const INVOICE: ElectronicInvoiceDocument = {
  environment: 'testing',
  // 10:30:00 en Colombia.
  issuedAt: TICKET.issuedAt,
  number: '25',
  numbering: { ...TICKET.numbering, prefix: 'FE', from: '1', to: '5000' },
  software: TICKET.software,
  issuer: {
    ...TICKET.issuer,
    taxLevelCodes: ['O-48'],
    email: 'facturas@laesquina.co',
  },
  buyer: {
    idType: '31',
    id: '860002964',
    name: 'Cliente Empresa S.A.',
    personType: 'legal',
    taxScheme: '01',
    taxLevelCodes: ['O-13', 'O-48'],
    email: 'compras@cliente.co',
    fiscalAddress: BOGOTA,
  },
  payments: [{ meansCode: '49' }],
  lines: [SODA, RICE, COFFEE, { ...BAGS, referencePrice: '100' }],
  taxSubtotals: TICKET.taxSubtotals,
  totals: TICKET.totals,
};
