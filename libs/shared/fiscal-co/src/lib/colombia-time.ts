/**
 * Fecha y hora fiscal en Colombia (UTC-5 fijo, sin horario de verano). La
 * hora entra como parámetro: el código fiscal no lee el reloj.
 *
 * `IssueDate` e `IssueTime` del XML y del CUDE salen solo de esta función:
 * descarta los milisegundos, y otro redondeo daría un CUDE distinto al XML.
 */
import { FiscalError } from './fiscal-error';

const COLOMBIA_OFFSET_MS = -5 * 60 * 60 * 1000;

export interface IssueDateTime {
  /** `AAAA-MM-DD` */
  readonly issueDate: string;
  /** `HH:MM:SS-05:00` */
  readonly issueTime: string;
}

export function toColombiaIssueDateTime(instant: Date): IssueDateTime {
  const time = instant instanceof Date ? instant.getTime() : Number.NaN;
  if (Number.isNaN(time)) {
    throw new FiscalError(
      'INVALID_DATE',
      'El instante de emisión no es válido',
    );
  }
  // Los campos UTC de este instante corrido son la hora local de Colombia.
  const iso = new Date(time + COLOMBIA_OFFSET_MS).toISOString();
  return {
    issueDate: iso.slice(0, 10),
    issueTime: `${iso.slice(11, 19)}-05:00`,
  };
}
