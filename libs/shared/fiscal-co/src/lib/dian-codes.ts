/**
 * Códigos y literales del Anexo DEE v1.0 que usan el tiquete POS y su nota, y
 * los del anexo de factura v1.9 (`INVOICE_*`). Son el catálogo de la DIAN, no
 * tarifas: las tarifas llegan como datos (regla 10).
 */
import type { PartyTaxSchemeCode, PersonType } from './pos-ticket-types';

export const UBL_VERSION = 'UBL 2.1';
/** §16.4.1: documento equivalente sin más de un modo de operación. */
export const POS_CUSTOMIZATION_ID = '10';
/** DEAD03 (en el anexo, con un espacio inicial que tomamos por errata). */
export const POS_PROFILE_ID = 'DIAN 2.1: Documento Equivalente POS';
/** §16.3: tiquete de máquina registradora con sistema P.O.S. */
export const POS_INVOICE_TYPE_CODE = '20';
export const CURRENCY = 'COP';

/** §16.4.2: nota de ajuste con referencia a un tiquete POS. */
export const NOTE_CUSTOMIZATION_ID = '20';
/** NAAD03 (en el anexo, con un espacio sobrante que tomamos por errata). */
export const NOTE_PROFILE_ID =
  'DIAN 2.1: Nota de ajuste crédito al documento equivalente';
/** §16.3: nota de ajuste de tipo crédito. */
export const NOTE_TYPE_CODE = '94';
/** §16.6: concepto de corrección. */
export const CORRECTION_CODES = ['1', '2', '3', '4', '5'];
/** §16.12: el precio de referencia es el valor comercial. */
export const REFERENCE_PRICE_TYPE_CODE = '1';

/** Anexo de factura v1.9, §13.1.5.1: operación estándar. */
export const INVOICE_CUSTOMIZATION_ID = '10';
/** FAD03 (en el anexo, con un espacio inicial que tomamos por errata). */
export const INVOICE_PROFILE_ID = 'DIAN 2.1: Factura Electrónica de Venta';
/** §13.1.3: factura electrónica de venta. */
export const INVOICE_TYPE_CODE = '01';

export const DIAN_AGENCY_ID = '195';
export const DIAN_AGENCY_NAME =
  'CO, DIAN (Dirección de Impuestos y Aduanas Nacionales)';
/** NIT de la DIAN y su DV (DEAB33-DEAB35). */
export const DIAN_NIT = '800197268';
export const NIT_SCHEME_NAME = '31';

/** §16.5.3. */
export const PERSON_TYPE_CODE: Readonly<Record<PersonType, string>> = {
  legal: '1',
  natural: '2',
};

/** §16.5.5. */
export const PARTY_TAX_SCHEME_NAME: Readonly<
  Record<PartyTaxSchemeCode, string>
> = {
  '01': 'IVA',
  '04': 'INC',
  ZA: 'IVA e INC',
  ZZ: 'No aplica',
};

/** Consumidor final (§8.2): cédula (13), nombre y tributo «No aplica». */
export const FINAL_CONSUMER_NAME = 'Consumidor Final';
export const FINAL_CONSUMER_ID_TYPE = '13';

export type TaxCalculationKind = 'percent' | 'perUnit';

/**
 * Tributos de línea soportados (§16.5.2): identificador, nombre y forma de
 * cálculo. ICA (03) tiene su propia regla de porcentaje (por mil) e IBUA (34)
 * otra fórmula por unidad: quedan fuera hasta que se diseñen.
 */
export const SUPPORTED_TAX_SCHEMES: Readonly<
  Record<string, { readonly name: string; readonly kind: TaxCalculationKind }>
> = {
  '01': { name: 'IVA', kind: 'percent' },
  '04': { name: 'INC', kind: 'percent' },
  '22': { name: 'INC Bolsas', kind: 'perUnit' },
  '35': { name: 'ICUI', kind: 'percent' },
};

/** §16.5.4.1: «No aplica - Otros». */
export const NO_TAX_LEVEL = 'R-99-PN';
/** §16.5.4.1. */
export const TAX_LEVEL_CODES = ['O-13', 'O-15', 'O-23', 'O-47', 'R-99-PN'];

/** §16.5.1, solo los de número numérico (hallazgo 4). */
export const BUYER_ID_TYPES = [
  '11',
  '12',
  '13',
  '21',
  '22',
  '31',
  '41',
  '42',
  '47',
  '48',
  '91',
];

/** Factura, tabla 13.2.6.1: agrega IVA (O-48) y no responsable de IVA (O-49). */
export const INVOICE_TAX_LEVEL_CODES = [...TAX_LEVEL_CODES, 'O-48', 'O-49'];
/** Factura, tabla 13.2.1: agrega el NIT de otro país (50). */
export const INVOICE_BUYER_ID_TYPES = [...BUYER_ID_TYPES, '50'];
/** Factura (FAK21): documentos de extranjeros, que pueden llevar letras. */
export const INVOICE_FOREIGN_ID_TYPES = [
  '21',
  '22',
  '41',
  '42',
  '47',
  '48',
  '50',
];

/** Forma de pago (§16.8.1): el tiquete POS solo admite contado (DEAN02). */
export const PAYMENT_MEANS_CASH = '1';

/** §16.8.2: códigos de medio de pago. */
export const PAYMENT_MEANS_CODES = [
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '9',
  '10',
  '11',
  '12',
  '13',
  '14',
  '15',
  '16',
  '17',
  '18',
  '19',
  '20',
  '21',
  '22',
  '23',
  '24',
  '25',
  '26',
  '27',
  '28',
  '29',
  '30',
  '31',
  '32',
  '33',
  '34',
  '35',
  '36',
  '37',
  '38',
  '39',
  '40',
  '41',
  '42',
  '43',
  '44',
  '45',
  '46',
  '47',
  '48',
  '49',
  '50',
  '51',
  '52',
  '53',
  '60',
  '61',
  '62',
  '63',
  '64',
  '65',
  '66',
  '67',
  '70',
  '71',
  '72',
  '74',
  '75',
  '76',
  '77',
  '78',
  '91',
  '92',
  '93',
  '94',
  '95',
  '96',
  '97',
  'ZZZ',
];

/** §16.9: GTIN, esquema 010, agencia 9, justificado a 14 dígitos. */
export const GTIN_SCHEME = { id: '010', name: 'GTIN', agencyId: '9' } as const;
/** §16.9: estándar de adopción del contribuyente (código interno). */
export const SELLER_STANDARD_SCHEME = {
  id: '999',
  /**
   * Literal de la tabla. En el tiquete el valor no se valida, pero su ausencia
   * se rechaza (DEAZ13); en la factura debe ser el de la tabla 13.3.5 (FAZ12).
   */
  name: 'Estándar de adopción del contribuyente',
} as const;

/** Atributos de `sts:InvoiceSource/cbc:IdentificationCode` (DEAB14-DEAB17). */
export const INVOICE_SOURCE = {
  code: 'CO',
  listAgencyID: '6',
  listAgencyName: 'United Nations Economic Commission for Europe',
  listSchemeURI:
    'urn:oasis:names:specification:ubl:codelist:gc:CountryIdentificationCode-2.1',
} as const;

/** Namespaces (Anexo DEE v1.0, tabla 1). */
export const NAMESPACES = {
  xmlns: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
  'xmlns:cac':
    'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
  'xmlns:cbc':
    'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
  'xmlns:ext':
    'urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2',
  'xmlns:sts': 'dian:gov:co:facturaelectronica:Structures-2-1',
  'xmlns:ds': 'http://www.w3.org/2000/09/xmldsig#',
  'xmlns:xades': 'http://uri.etsi.org/01903/v1.3.2#',
  'xmlns:xades141': 'http://uri.etsi.org/01903/v1.4.1#',
} as const;

export const CREDIT_NOTE_NAMESPACES = {
  ...NAMESPACES,
  xmlns: 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2',
} as const;
