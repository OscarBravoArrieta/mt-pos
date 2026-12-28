/**
 * CUFE de la factura electrónica de venta. Fuente: Resolución DIAN 000165 de
 * 2023, Anexo Técnico de factura electrónica de venta v1.9, §11.2.
 *
 *   CUFE = SHA-384(NumFac + FecFac + HorFac + ValFac + "01" + ValImp1 + "04"
 *          + ValImp2 + "03" + ValImp3 + ValTot + NitOFE + NumAdq + ClTec
 *          + TipoAmbiente)
 *
 * Es la fórmula del CUDE con otro secreto: la clave técnica del rango de
 * numeración en vez del PIN del software. Cada rango trae la suya.
 */
import { buildCudeSeed, type CudeDocument, sha384Hex } from './cude';
import type { FiscalSecret } from './fiscal-secret';

/** Algoritmo que va en `cbc:UUID/@schemeName` (FAD08). */
export const CUFE_SCHEME_NAME = 'CUFE-SHA384';

/**
 * `CompanyID` del adquiriente en la factura (FAK21): hasta 20 caracteres, que
 * es el límite de `PartyIdentification/ID` (FAK62). A diferencia del tiquete,
 * admite letras (documentos extranjeros).
 */
export const INVOICE_BUYER_ID_PATTERN = /^[A-Za-z0-9]{3,20}$/;

/** Calcula el CUFE: 96 caracteres hexadecimales en minúscula. */
export function computeCufe(
  doc: CudeDocument,
  technicalKey: FiscalSecret,
): string {
  return sha384Hex(buildCudeSeed(doc, technicalKey, INVOICE_BUYER_ID_PATTERN));
}
