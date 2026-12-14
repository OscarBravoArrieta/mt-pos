// Dominio puro: se ejecuta igual en la caja y en el backend.
export { newId, isUuid, isUuidV7 } from './lib/ids';
export {
  DEFAULT_SCALE_LABEL_FORMAT,
  gs1CheckDigit,
  gs1LookupForms,
  hasValidGs1CheckDigit,
  isGs1Shaped,
  isValidScaleLabelFormat,
  parseScaleLabel,
  type ScaleLabel,
  type ScaleLabelFormat,
  type ScaleLabelValueKind,
} from './lib/barcode';
