/**
 * Secreto con el que se calcula el CUDE o el CUFE y la huella del software
 * (regla 13).
 * Viaja aparte de los datos del documento para que nunca termine en un evento
 * de sync, en la carga útil del proveedor ni en un log: al serializarlo o
 * convertirlo en texto sale `[REDACTED]`.
 *
 * Hoy es el PIN del software (Anexo DEE v1.0, §14.1.3). Si el proveedor
 * confirma que el CUDE del POS usa la clave técnica del rango (§14.2), se pasa
 * `technicalKey` como `cudeKey` a `buildPosTicket`; quien la usa no cambia
 * (`docs/pruebas-de-concepto/fiscal.md`).
 */
import { FiscalError } from './fiscal-error';

const REDACTED = '[REDACTED]';

export class FiscalSecret {
  readonly #value: string;

  private constructor(
    value: unknown,
    /** Qué secreto es: cruzarlos daría un CUFE erróneo sin aviso. */
    readonly kind: 'softwarePin' | 'technicalKey',
  ) {
    if (typeof value !== 'string' || !/^\S+$/.test(value)) {
      // El mensaje no repite el valor.
      throw new FiscalError(
        'INVALID_SOFTWARE_CREDENTIAL',
        'El secreto del software está vacío, tiene espacios o no es texto',
      );
    }
    this.#value = value;
  }

  /** PIN del software registrado ante la DIAN. */
  static softwarePin(value: string): FiscalSecret {
    return new FiscalSecret(value, 'softwarePin');
  }

  /** Clave técnica del rango de facturación (CUFE de la factura). */
  static technicalKey(value: string): FiscalSecret {
    return new FiscalSecret(value, 'technicalKey');
  }

  /** Solo para el cálculo dentro de esta librería. */
  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }
}
