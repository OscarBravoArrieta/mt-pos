// API pública. `buildCudeSeed` no se exporta: la cadena contiene el secreto.
export {
  type IssueDateTime,
  toColombiaIssueDateTime,
} from './lib/colombia-time';
export {
  computeCude,
  CUDE_SCHEME_NAME,
  type CudeDocument,
  type DianEnvironment,
  FINAL_CONSUMER_ID,
} from './lib/cude';
export { dianQrUrl } from './lib/dian-qr';
export { FiscalError, type FiscalErrorCode } from './lib/fiscal-error';
export { FiscalSecret } from './lib/fiscal-secret';
export { isValidNitCheckDigit, nitCheckDigit } from './lib/nit';
export {
  buildPosTicket,
  type PosTicket,
  type PosTicketSecrets,
} from './lib/pos-ticket';
export type * from './lib/pos-ticket-types';
export {
  computeSoftwareSecurityCode,
  type SoftwareSecurityCodeInput,
} from './lib/software-security-code';
