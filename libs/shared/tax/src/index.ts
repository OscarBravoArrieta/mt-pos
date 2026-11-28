// Motor de impuestos. Reglas y casos: docs/specs/motor-impuestos.md
export { calculateLine } from './lib/calculate-line';
export { calculateDocument } from './lib/calculate-document';
export {
  resolveRate,
  resolveAssignedRate,
  colombiaStartOfDay,
} from './lib/resolve-rate';
export { TaxEngineError, type TaxEngineErrorCode } from './lib/errors';
export type * from './lib/types';
