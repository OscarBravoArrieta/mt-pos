/**
 * URL de consulta del documento en la DIAN (Anexo DEE v1.0, §14.4): el valor
 * de `sts:QRCode`. El contenido completo del QR impreso (§14.3) se define con
 * el XML, en el paso 2 de la prueba fiscal.
 */
import { type DianEnvironment, environmentCode } from './cude';
import { FiscalError } from './fiscal-error';

const SEARCH_QR_BASE: Readonly<Record<DianEnvironment, string>> = {
  production: 'https://catalogo-vpfe.dian.gov.co/document/searchqr',
  testing: 'https://catalogo-vpfe-hab.dian.gov.co/document/searchqr',
};

export function dianQrUrl(cude: string, environment: DianEnvironment): string {
  if (!/^[0-9a-f]{96}$/.test(cude)) {
    throw new FiscalError(
      'INVALID_CUDE',
      'cude: debe tener 96 caracteres hexadecimales en minúscula',
    );
  }
  environmentCode(environment); // valida el ambiente
  return `${SEARCH_QR_BASE[environment]}?documentkey=${cude}`;
}
