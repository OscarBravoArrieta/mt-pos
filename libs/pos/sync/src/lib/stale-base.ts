/**
 * Base local restaurada o clonada que sigue con su credencial
 * (docs/arquitectura.md §5, «Base local desactualizada»).
 *
 * El servidor solo conoce los `local_seq` que esta caja asignó: una caja
 * legítima nunca va atrás de lo que él recibió. Si va atrás, su base es una
 * copia vieja y cada venta repetiría `local_seq` y consecutivos DIAN ya
 * impresos (regla 6).
 *
 * Dos señales marcan `sync_state.stale_since` y bloquean la venta
 * (`STALE_LOCAL_DATA`):
 * - `syncPush` y `syncPull` devuelven `lastReceivedSeq` y la caja va atrás.
 * - El servidor responde `CONFLICT` con `LOCAL_SEQ_REUSED` a un evento de la
 *   caja: otro evento ya usó ese `local_seq`. Un reenvío legítimo trae el
 *   mismo `eventId` y no llega aquí. Cubre la copia que vendió sin red más
 *   allá del hueco (no queda atrás) y marca las dos copias si hay dos activas.
 * El sync sigue enviando: lo vendido después de restaurar son ventas reales y
 * el servidor manda los `local_seq` repetidos a revisión. La marca nunca se
 * borra sola: soporte enrola la caja como terminal nueva.
 */
import type { LocalTransaction } from './local-database';

/**
 * Último `local_seq` que asignó la caja. `sqlite_sequence` lo conserva
 * aunque se poden filas del outbox; el MAX cubre una base sin esa fila.
 */
export async function lastLocalSeqIn(tx: LocalTransaction): Promise<number> {
  const [row] = await tx.query<{ last: number | null }>(
    `SELECT MAX(
       COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'outbox'), 0),
       COALESCE((SELECT MAX(local_seq) FROM outbox), 0)
     ) AS last`,
    [],
  );
  return Number(row?.last ?? 0);
}

/**
 * Compara el último `local_seq` de la caja con el mayor que recibió el
 * servidor y, si va atrás, deja la marca. Corre en la misma transacción que
 * procesa la respuesta. `serverTime` es la hora de la respuesta: la marca no
 * depende del reloj de la caja.
 *
 * Devuelve `true` si esta respuesta muestra que la base va atrás.
 */
export async function recordServerProgress(
  tx: LocalTransaction,
  lastReceivedSeq: string | null | undefined,
  serverTime: string,
): Promise<boolean> {
  // Servidor anterior (sin el campo), nada recibido o valor inválido.
  if (
    typeof lastReceivedSeq !== 'string' ||
    !/^\d{1,19}$/.test(lastReceivedSeq)
  ) {
    return false;
  }
  const local = await lastLocalSeqIn(tx);
  if (BigInt(local) >= BigInt(lastReceivedSeq)) return false;
  await markStaleBase(tx, serverTime, local, lastReceivedSeq);
  return true;
}

/**
 * Deja la marca de base vieja. La primera detección fija `stale_since`; las
 * siguientes solo actualizan las cifras (sin borrar la del servidor si esta
 * señal no la trae).
 */
export async function markStaleBase(
  tx: LocalTransaction,
  serverTime: string,
  localSeq: number,
  serverSeq: string | null,
): Promise<void> {
  await tx.execute(
    `UPDATE sync_state
        SET stale_since = COALESCE(stale_since, ?),
            stale_local_seq = ?,
            stale_server_seq = COALESCE(?, stale_server_seq)
      WHERE id = 1`,
    [serverTime, localSeq, serverSeq],
  );
}

/** `stale_since` si la base está marcada como copia vieja, o `null`. */
export async function staleSince(tx: LocalTransaction): Promise<string | null> {
  const [row] = await tx.query<{ stale_since: string | null }>(
    'SELECT stale_since FROM sync_state WHERE id = 1',
    [],
  );
  return row?.stale_since ?? null;
}
