/**
 * CUDE del documento equivalente electrónico (tiquete POS) y de su nota de
 * ajuste. Fuente: Resolución DIAN 000165 de 2023, Anexo Técnico de documento
 * equivalente electrónico v1.0, §14.1.3 a §14.1.6 (igual en la compilación de
 * la Resolución 000227 de 2025, Anexo T5.2).
 *
 *   CUDE = SHA-384(NumFac + FecFac + HorFac + ValFac + "01" + ValImp1 + "04"
 *          + ValImp2 + "03" + ValImp3 + ValTot + NitOFE + NumAdq
 *          + Software-PIN + TipoAmbiente)
 *
 * Función pura: corre igual en la caja (offline) y en el backend.
 */
import { sha384 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { FiscalError } from './fiscal-error';
import type { FiscalSecret } from './fiscal-secret';

/** Ambiente de destino (§16.1.1): `cbc:ProfileExecutionID`. */
export type DianEnvironment = 'production' | 'testing';

const DIAN_ENVIRONMENT_CODE: Readonly<Record<DianEnvironment, string>> = {
  production: '1',
  testing: '2',
};

/** Adquiriente no identificado en el tiquete POS (§8.2, `CompanyID`). */
export const FINAL_CONSUMER_ID = '222222222222';

/** Algoritmo que va en `cbc:UUID/@schemeName`. */
export const CUDE_SCHEME_NAME = 'CUDE-SHA384';

/**
 * Datos del documento tal como van en el XML. Los valores monetarios son
 * strings decimales ya redondeados por el motor de impuestos: nunca `number`.
 */
export interface CudeDocument {
  /** `cbc:ID`: prefijo concatenado con el número, p. ej. `POS1001`. */
  readonly documentNumber: string;
  /** `cbc:IssueDate`, `AAAA-MM-DD`, hora de Colombia. */
  readonly issueDate: string;
  /** `cbc:IssueTime`, `HH:MM:SS-05:00`. */
  readonly issueTime: string;
  /** `LegalMonetaryTotal/LineExtensionAmount`: valor sin impuestos. */
  readonly lineExtensionAmount: string;
  /**
   * `TaxTotal/TaxAmount` de cada tributo; `'0.00'` si no está referenciado.
   * Son obligatorios para que olvidar uno no equivalga a una venta exenta.
   * El impuesto a las bolsas (22) y el ICUI (35) no entran en el CUDE.
   */
  readonly taxes: {
    /** 01 IVA */
    readonly iva: string;
    /** 04 Impuesto Nacional al Consumo */
    readonly inc: string;
    /** 03 ICA */
    readonly ica: string;
  };
  /** `LegalMonetaryTotal/PayableAmount`. */
  readonly payableAmount: string;
  /** NIT del emisor sin puntos, guiones ni dígito de verificación. */
  readonly issuerNit: string;
  /**
   * `CompanyID` del adquiriente (tipo N, 1 a 13 dígitos, §8.2) o
   * `FINAL_CONSUMER_ID`.
   */
  readonly buyerId: string;
  readonly environment: DianEnvironment;
}

/** Calcula el CUDE: 96 caracteres hexadecimales en minúscula. */
export function computeCude(doc: CudeDocument, secret: FiscalSecret): string {
  return sha384Hex(buildCudeSeed(doc, secret));
}

/**
 * Cadena que entra al hash. Contiene el secreto: no se exporta desde la
 * librería; existe aparte solo para probarla contra el ejemplo del anexo.
 */
export function buildCudeSeed(
  doc: CudeDocument,
  secret: FiscalSecret,
  buyerIdPattern: RegExp = BUYER_ID_PATTERN,
): string {
  const taxes: unknown = doc.taxes;
  if (typeof taxes !== 'object' || taxes === null) {
    throw new FiscalError(
      'INVALID_AMOUNT',
      'taxes: falta el objeto de tributos',
    );
  }
  return [
    validateDocumentNumber(doc.documentNumber),
    issueDate(doc.issueDate),
    issueTime(doc.issueTime),
    amount(doc.lineExtensionAmount, 'lineExtensionAmount'),
    '01',
    amount(doc.taxes.iva, 'taxes.iva'),
    '04',
    amount(doc.taxes.inc, 'taxes.inc'),
    '03',
    amount(doc.taxes.ica, 'taxes.ica'),
    amount(doc.payableAmount, 'payableAmount'),
    identification(doc.issuerNit, 'issuerNit', NIT_PATTERN),
    identification(doc.buyerId, 'buyerId', buyerIdPattern),
    secret.reveal(),
    environmentCode(doc.environment),
  ].join('');
}

export function sha384Hex(value: string): string {
  return bytesToHex(sha384(utf8ToBytes(value)));
}

/** Código del ambiente; falla si llega un valor desconocido (p. ej. de SQLite). */
export function environmentCode(environment: DianEnvironment): string {
  if (!Object.hasOwn(DIAN_ENVIRONMENT_CODE, environment)) {
    throw new FiscalError(
      'INVALID_ENVIRONMENT',
      `environment: "${String(environment)}" no es production ni testing`,
    );
  }
  return DIAN_ENVIRONMENT_CODE[environment];
}

// Sin ceros a la izquierda y como mucho dos decimales.
const AMOUNT_PATTERN = /^(0|[1-9]\d*)(\.\d{1,2})?$/;
const DOCUMENT_NUMBER_PATTERN = /^[A-Za-z0-9]{1,20}$/;
const NIT_PATTERN = /^\d{1,15}$/;
// §8.2, DEAK21: CompanyID del adquiriente es numérico de 1 a 13 dígitos.
const BUYER_ID_PATTERN = /^\d{1,13}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
// Colombia no tiene horario de verano: la hora fiscal siempre es -05:00.
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d-05:00$/;

/**
 * Valor con punto decimal y dos decimales, sin separadores de miles. El anexo
 * dice que la DIAN trunca a dos decimales; aquí no se trunca: el motor de
 * impuestos siempre entrega dos decimales, y un valor con más es un error
 * aguas arriba que no debe llegar al XML.
 */
function amount(value: unknown, field: string): string {
  if (typeof value !== 'string' || !AMOUNT_PATTERN.test(value)) {
    throw new FiscalError(
      'INVALID_AMOUNT',
      `${field}: "${String(value)}" no es un valor válido (texto sin signo ni separadores de miles, máximo 2 decimales)`,
    );
  }
  const [integer, decimals = ''] = value.split('.');
  return `${integer}.${decimals.padEnd(2, '0')}`;
}

/** Prefijo y número del documento (`cbc:ID`). */
export function validateDocumentNumber(value: unknown): string {
  if (typeof value !== 'string' || !DOCUMENT_NUMBER_PATTERN.test(value)) {
    throw new FiscalError(
      'INVALID_DOCUMENT_NUMBER',
      `documentNumber: "${String(value)}" debe ser prefijo y número, sin espacios ni guiones`,
    );
  }
  return value;
}

function issueDate(value: unknown): string {
  const match = typeof value === 'string' ? DATE_PATTERN.exec(value) : null;
  const [year, month, day] = match ? match.slice(1).map(Number) : [];
  const date = match ? new Date(Date.UTC(year, month - 1, day)) : null;
  if (
    !date ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new FiscalError(
      'INVALID_DATE',
      `issueDate: "${String(value)}" no es una fecha AAAA-MM-DD válida`,
    );
  }
  return value as string;
}

function issueTime(value: unknown): string {
  if (typeof value !== 'string' || !TIME_PATTERN.test(value)) {
    throw new FiscalError(
      'INVALID_TIME',
      `issueTime: "${String(value)}" debe ser HH:MM:SS-05:00`,
    );
  }
  return value;
}

function identification(
  value: unknown,
  field: string,
  pattern: RegExp,
): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    // No repite el valor: la identificación del comprador es un dato personal.
    throw new FiscalError(
      'INVALID_IDENTIFICATION',
      `${field}: solo dígitos, sin puntos, guiones ni dígito de verificación`,
    );
  }
  return value;
}
