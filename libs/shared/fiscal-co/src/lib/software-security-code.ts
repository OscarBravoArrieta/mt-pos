/**
 * Huella del software (`sts:SoftwareSecurityCode`). Anexo DEE v1.0, §14.5:
 *
 *   SoftwareSecurityCode = SHA-384(Id Software + Pin + NroDocumento)
 */
import { sha384Hex, validateDocumentNumber } from './cude';
import { FiscalError } from './fiscal-error';
import type { FiscalSecret } from './fiscal-secret';

export interface SoftwareSecurityCodeInput {
  /** Identificador del software asignado por la DIAN al activarlo. */
  readonly softwareId: string;
  /** `cbc:ID` del documento: prefijo y número. */
  readonly documentNumber: string;
}

export function computeSoftwareSecurityCode(
  input: SoftwareSecurityCodeInput,
  pin: FiscalSecret,
): string {
  const softwareId: unknown = input.softwareId;
  if (typeof softwareId !== 'string' || !/^\S+$/.test(softwareId)) {
    throw new FiscalError(
      'INVALID_SOFTWARE_CREDENTIAL',
      'softwareId: vacío, con espacios o no es texto',
    );
  }
  const documentNumber = validateDocumentNumber(input.documentNumber);
  return sha384Hex(softwareId + pin.reveal() + documentNumber);
}
