import { v7 as uuidv7 } from 'uuid';

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UUID_ANY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Id nuevo para todo lo que nace en la caja o en el backend (CLAUDE.md, regla 3).
 *
 * UUIDv7: los primeros 48 bits son la hora en milisegundos, así que los ids
 * quedan ordenados por creación y sirven como clave primaria sin fragmentar
 * los índices. `uuid` los genera monótonos dentro de un mismo proceso.
 *
 * El orden **no** se garantiza entre procesos ni si el reloj retrocede (NTP,
 * batería del RTC agotada). Por eso el orden de los eventos sale de
 * `outbox.local_seq`, nunca del id. La unicidad sí se mantiene: el resto del
 * id es aleatorio (`crypto.getRandomValues`).
 *
 * Es la única puerta a la librería `uuid`: el resto del código usa `newId()`.
 */
export function newId(): string {
  return uuidv7();
}

/** `true` si `value` es un UUIDv7 en minúsculas con la variante RFC 9562. */
export function isUuidV7(value: string): boolean {
  return UUID_V7.test(value);
}

/** `true` si `value` es un UUID (versiones 1 a 8) en minúsculas. */
export function isUuid(value: string): boolean {
  return UUID_ANY.test(value);
}
