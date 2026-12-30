import type { ShiftFailure } from './shift-bridge';

/** El turno o el movimiento no se registró: nada quedó escrito. */
export class ShiftError extends Error {
  override readonly name = 'ShiftError';
  constructor(
    readonly code: ShiftFailure,
    message: string,
  ) {
    super(message);
  }
}
