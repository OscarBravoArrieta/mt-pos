/**
 * ¿La base y el reloj de la caja permiten registrar hechos nuevos? Lo revisan
 * la venta y la apertura del turno, en su misma transacción y sin red.
 */
import { MAX_CLOCK_SKEW_MS } from '@mt-pos/shared-contracts';
import type { LocalTransaction } from '@mt-pos/pos-sync';

/** Tolerancia para detectar que el reloj del equipo retrocedió. */
const CLOCK_BACKWARDS_TOLERANCE_MS = 60_000;

export type RegisterProblemCode =
  | 'INITIAL_PULL_PENDING'
  | 'STALE_LOCAL_DATA'
  | 'CLOCK_NOT_VERIFIED'
  | 'CLOCK_SKEW';

/** Lo que impide operar, o `null` si la caja está bien. */
export async function registerProblem(
  tx: LocalTransaction,
  now: Date,
): Promise<{ code: RegisterProblemCode; message: string } | null> {
  const [sync] = await tx.query<{
    clock_skew_ms: number | null;
    last_sync_at: string | null;
    stale_since: string | null;
    initial_pull_at: string | null;
  }>(
    'SELECT clock_skew_ms, last_sync_at, stale_since, initial_pull_at FROM sync_state WHERE id = 1',
    [],
  );
  if (!sync?.initial_pull_at) {
    // Enrolada pero sin su primera descarga completa (se cortó la red a
    // mitad): le pueden faltar productos, medios de pago o su rango DIAN.
    // Solo pasa antes de la primera descarga; después vende sin red.
    return {
      code: 'INITIAL_PULL_PENDING',
      message: 'La caja aún no termina de descargar sus datos del servidor',
    };
  }
  if (sync.stale_since) {
    // Base restaurada o clonada: el servidor ya recibió de esta terminal
    // ventas que esta base no tiene. Vender repetiría consecutivos DIAN
    // ya impresos (regla 6). Soporte la enrola como terminal nueva.
    return {
      code: 'STALE_LOCAL_DATA',
      message: 'La base de la caja es una copia vieja: no puede operar',
    };
  }
  if (sync.clock_skew_ms == null) {
    // El enrolamiento exige red: una caja sin ninguna medición no vende.
    return {
      code: 'CLOCK_NOT_VERIFIED',
      message: 'La hora del equipo aún no se ha verificado con el servidor',
    };
  }
  if (Math.abs(sync.clock_skew_ms) > MAX_CLOCK_SKEW_MS) {
    return {
      code: 'CLOCK_SKEW',
      message: 'La hora del equipo difiere más de 5 minutos de la del servidor',
    };
  }
  // Sin red no hay medición nueva: se detecta si el reloj retrocedió
  // (p. ej. batería del BIOS agotada) frente a lo último que se registró.
  const [last] = await tx.query<{ last_sale: string | null }>(
    'SELECT MAX(occurred_at) AS last_sale FROM sale',
    [],
  );
  const latestKnown = Math.max(
    Date.parse(last?.last_sale ?? '') || 0,
    Date.parse(sync.last_sync_at ?? '') || 0,
  );
  if (now.getTime() < latestKnown - CLOCK_BACKWARDS_TOLERANCE_MS) {
    return {
      code: 'CLOCK_SKEW',
      message:
        'La hora del equipo es anterior a la última venta o sincronización',
    };
  }
  return null;
}
