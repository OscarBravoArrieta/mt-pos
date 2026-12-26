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
 * borra sola: soporte enrola la caja como terminal nueva o, ante un falso
 * positivo, la desbloquea (`clear-stale-base`, ver `applyStaleClearance`).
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
 * Deja la marca de base vieja. La primera detección fija `stale_since`; cada
 * detección mueve `stale_last_at` (con la que se compara un desbloqueo) y
 * actualiza las cifras (sin borrar la del servidor si esta señal no la trae).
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
            stale_last_at = ?,
            stale_local_seq = ?,
            stale_server_seq = COALESCE(?, stale_server_seq)
      WHERE id = 1`,
    [serverTime, serverTime, localSeq, serverSeq],
  );
}

/** Código del servidor para un `local_seq` ya usado por otro evento. */
const LOCAL_SEQ_REUSED = 'LOCAL_SEQ_REUSED';

/**
 * Desbloqueo por soporte (`clear-stale-base`; docs/specs/protocolo-sync.md,
 * «Base restaurada»). Corre en la misma transacción que procesa la respuesta,
 * DESPUÉS de aplicar sus resultados y de `recordServerProgress`: así ve las
 * detecciones de esta misma respuesta.
 *
 * Solo actúa si el desbloqueo es posterior a la ÚLTIMA detección
 * (`stale_last_at`, o `stale_since` en una base marcada antes de la migración
 * 13; las dos, horas del servidor) y si en esta respuesta la base ya no va
 * atrás de `lastReceivedSeq` (que debe venir: sin él no se sabe). Entonces:
 *
 * 1. Devuelve a la cola las filas en revisión por `LOCAL_SEQ_REUSED`.
 * 2. Borra la marca solo si no queda ninguna fila por enviar con ese error:
 *    el servidor ya respondió por todas. Si eran el mismo evento (falso
 *    positivo), responde lo guardado (`APPLIED`) y la marca se borra en la
 *    respuesta siguiente; si no, vuelve a mandarlas a conflicto, la caja se
 *    marca con una hora posterior al desbloqueo y nunca vende entretanto.
 *
 * Devuelve `true` si borró la marca.
 */
export async function applyStaleClearance(
  tx: LocalTransaction,
  lastReceivedSeq: string | null | undefined,
  staleClearedAt: string | null | undefined,
): Promise<boolean> {
  if (typeof staleClearedAt !== 'string') return false;
  const clearedMs = Date.parse(staleClearedAt);
  if (Number.isNaN(clearedMs)) return false;
  const [mark] = await tx.query<{
    stale_since: string | null;
    stale_last_at: string | null;
  }>('SELECT stale_since, stale_last_at FROM sync_state WHERE id = 1', []);
  const lastDetection = mark?.stale_last_at ?? mark?.stale_since ?? null;
  if (lastDetection === null) return false;
  const detectedMs = Date.parse(lastDetection);
  // Una marca con hora ilegible no se borra: no se sabe si es posterior.
  if (Number.isNaN(detectedMs) || detectedMs >= clearedMs) return false;
  if (
    typeof lastReceivedSeq !== 'string' ||
    !/^\d{1,19}$/.test(lastReceivedSeq)
  ) {
    return false;
  }
  if (BigInt(await lastLocalSeqIn(tx)) < BigInt(lastReceivedSeq)) return false;
  const reused = `CONFLICT: ${LOCAL_SEQ_REUSED}`;
  await tx.execute(
    `UPDATE outbox SET needs_review = 0, next_attempt_at = NULL
      WHERE needs_review = 1 AND status = 'PENDING' AND last_error = ?`,
    [reused],
  );
  const [waiting] = await tx.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM outbox
      WHERE status IN ('PENDING', 'SENT') AND last_error = ?`,
    [reused],
  );
  if (Number(waiting?.n ?? 0) > 0) return false;
  await tx.execute(
    `UPDATE sync_state
        SET stale_since = NULL, stale_last_at = NULL,
            stale_local_seq = NULL, stale_server_seq = NULL
      WHERE id = 1`,
    [],
  );
  return true;
}

/** `stale_since` si la base está marcada como copia vieja, o `null`. */
export async function staleSince(tx: LocalTransaction): Promise<string | null> {
  const [row] = await tx.query<{ stale_since: string | null }>(
    'SELECT stale_since FROM sync_state WHERE id = 1',
    [],
  );
  return row?.stale_since ?? null;
}
