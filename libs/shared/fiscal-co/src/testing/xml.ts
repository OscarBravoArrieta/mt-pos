/** Lectura del XML con XPath para las pruebas. */
import { DOMParser } from '@xmldom/xmldom';
import * as xpath from 'xpath';
import { FiscalError } from '../lib/fiscal-error';

const NS = {
  cn: 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2',
  inv: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
  cac: 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
  cbc: 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
  ext: 'urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2',
  sts: 'dian:gov:co:facturaelectronica:Structures-2-1',
};
const select = xpath.useNamespaces(NS);

export function parse(xml: string): Node {
  // xmldom y xpath tipan el DOM por separado: límite con librerías externas.
  return new DOMParser().parseFromString(xml, 'text/xml') as unknown as Node;
}
export const str = (expr: string, doc: Node) =>
  String(select(`string(${expr})`, doc));
export const count = (expr: string, doc: Node) =>
  Number(select(`count(${expr})`, doc));
export const nodes = (expr: string, doc: Node) => select(expr, doc) as Node[];

/** Ejecuta y devuelve el `FiscalError` que lanzó. */
export function fiscalError(run: () => unknown): FiscalError {
  try {
    run();
  } catch (error) {
    if (error instanceof FiscalError) return error;
    throw error;
  }
  throw new Error('No lanzó FiscalError');
}
