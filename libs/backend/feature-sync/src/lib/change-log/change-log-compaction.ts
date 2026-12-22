import { Prisma, type TenantPrismaClient } from '@mt-pos/backend-tenancy';

/** Filas de la bitácora que revisa cada lote (cada uno es su transacción). */
export const CHANGE_LOG_COMPACTION_BATCH = 10_000;

/**
 * Solo se borran filas con más de estos días. Una caja que lleva menos sin
 * red no ve referencias colgantes entre páginas (ver `compactChangeLog`).
 */
export const CHANGE_LOG_COMPACTION_HORIZON_DAYS = 30;

/** Índice de la migración 20261217150000_change_log_compaction_index. */
export const CHANGE_LOG_COMPACTION_INDEX =
  'ChangeLog_entity_entityId_version_idx';

export type ChangeLogCompactionErrorCode = 'INDEX_MISSING';

export class ChangeLogCompactionError extends Error {
  override readonly name = 'ChangeLogCompactionError';
  constructor(
    readonly code: ChangeLogCompactionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ChangeLogCompactionReport {
  /** Filas borradas: tenían otra más nueva del mismo grupo. */
  readonly deleted: number;
  readonly batches: number;
  /**
   * Hasta qué versión se revisó (BigInt en texto): la mayor anterior al
   * horizonte al empezar. Lo más nuevo queda para otra corrida.
   */
  readonly upToVersion: string;
}

/**
 * Compacta la bitácora de syncPull (docs/specs/protocolo-sync.md, «Compactación»):
 * borra cada fila de `ChangeLog` que tiene otra más nueva de la misma
 * `(entity, entityId, branchId)`, con el `branchId` nulo como un valor más.
 * De cada grupo queda solo la más nueva.
 *
 * Ninguna caja necesita recargar: syncPull envía la fila vigente, no la
 * histórica, y la fila que queda tiene una versión mayor que las que se
 * borran. Una caja, desde cualquier versión, termina igual que antes.
 *
 * Lo que sí cambia es el estado entre páginas. Ya sin compactar, una página
 * puede traer una entidad que referencia algo que la caja aún no tiene (la
 * página manda el estado vigente, no el de la fila que lee): una variante
 * con una tarifa que llega en la página siguiente. Compactar agranda esa
 * ventana, porque la referencia que la caja nunca tuvo puede quedar con una
 * versión muy posterior; si la caja aplica una página y pierde la red, esa
 * venta se bloquea (falla cerrada) hasta la siguiente. Por eso solo se
 * borran filas de más de `olderThanDays` (30 por defecto, con el reloj de la
 * base): ese estado intermedio más largo queda para la carga inicial, la
 * recarga por cambio de sucursal y las cajas que llevan más que eso sin red.
 *
 * Se agrupa también por sucursal porque hay filas que avisan a una sucursal
 * que algo salió de ella: un formato de báscula que cambia de sucursal deja
 * una fila con la sucursal anterior y otra con la nueva. Si se agrupara solo
 * por entidad, la fila más nueva sería la de la sucursal nueva, y la caja de
 * la anterior nunca se enteraría.
 *
 * Borra por lotes de versiones, cada uno en su propia sentencia: no retiene
 * bloqueos largos. No toma el bloqueo de la bitácora: borrar una fila que
 * tiene otra más nueva no cambia el orden de commit, y app-admin sigue
 * escribiendo mientras tanto. Repetirla no cambia nada.
 *
 * Sin el índice `(entity, entityId, version)` cada lote sería lentísimo: en
 * un tenant que aún no recibe la migración (van en oleadas, regla 12) falla
 * con `INDEX_MISSING` sin tocar nada.
 */
export async function compactChangeLog(
  db: TenantPrismaClient,
  options: {
    readonly batchSize?: number;
    /** Horizonte en días (por defecto 30); 0 compacta todo (pruebas). */
    readonly olderThanDays?: number;
    /** Solo estas entidades (`entityId`); por defecto, todas. Pruebas y soporte. */
    readonly entityIds?: readonly string[];
    /** Avance de cada lote (el comando lo imprime). */
    readonly onBatch?: (progress: {
      readonly batch: number;
      readonly deleted: number;
      readonly scannedUpTo: string;
    }) => void;
  } = {},
): Promise<ChangeLogCompactionReport> {
  const batchSize = options.batchSize ?? CHANGE_LOG_COMPACTION_BATCH;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError('batchSize debe ser un entero mayor que 0');
  }
  const olderThanDays =
    options.olderThanDays ?? CHANGE_LOG_COMPACTION_HORIZON_DAYS;
  if (!Number.isInteger(olderThanDays) || olderThanDays < 0) {
    throw new RangeError('olderThanDays debe ser un entero mayor o igual a 0');
  }
  if (options.entityIds?.length === 0) {
    return { deleted: 0, batches: 0, upToVersion: '0' };
  }
  const only = options.entityIds
    ? Prisma.sql`AND "entityId" IN (${Prisma.join([...options.entityIds])})`
    : Prisma.empty;

  const [index] = await db.$queryRaw<{ found: boolean }[]>`
    SELECT to_regclass(${`"${CHANGE_LOG_COMPACTION_INDEX}"`}) IS NOT NULL AS found`;
  if (!index?.found) {
    throw new ChangeLogCompactionError(
      'INDEX_MISSING',
      'Falta la migración 20261217150000_change_log_compaction_index',
    );
  }

  // Un solo corte para toda la corrida, con el reloj de la base (el mismo
  // que llena changedAt).
  const [top] = await db.$queryRaw<{ cutoff: Date; max: bigint | null }[]>`
    WITH c AS (SELECT now() - make_interval(days => ${olderThanDays}::int) AS cutoff)
    SELECT c.cutoff,
           (SELECT max("version") FROM "ChangeLog" WHERE "changedAt" < c.cutoff) AS max
    FROM c`;
  if (!top) throw new Error('Sin respuesta de la base');
  const cutoff = top.cutoff;
  const upTo = top.max ?? 0n;

  let after = 0n;
  let deleted = 0;
  let batches = 0;
  for (;;) {
    // El EXISTS ve la foto de antes del DELETE: dos filas viejas del mismo
    // grupo se borran juntas y la más nueva nunca, porque no tiene otra
    // más nueva. Una compactación simultánea tampoco puede borrarla.
    const [row] = await db.$queryRaw<{ hi: bigint | null; deleted: bigint }[]>`
      WITH win AS (
        SELECT "version" FROM "ChangeLog"
        WHERE "version" > ${after} AND "version" <= ${upTo} ${only}
        ORDER BY "version"
        LIMIT ${batchSize}
      ), gone AS (
        DELETE FROM "ChangeLog" c
        USING win
        WHERE c."version" = win."version"
          AND c."changedAt" < ${cutoff}
          AND EXISTS (
            SELECT 1 FROM "ChangeLog" n
            WHERE n."entity" = c."entity"
              AND n."entityId" = c."entityId"
              AND n."version" > c."version"
              AND (n."branchId" = c."branchId"
                   OR (n."branchId" IS NULL AND c."branchId" IS NULL))
          )
        RETURNING c."version"
      )
      SELECT (SELECT max("version") FROM win) AS hi,
             (SELECT count(*) FROM gone) AS deleted`;
    if (!row || row.hi === null) break;
    after = row.hi;
    batches++;
    deleted += Number(row.deleted);
    options.onBatch?.({
      batch: batches,
      deleted,
      scannedUpTo: after.toString(),
    });
  }
  return { deleted, batches, upToVersion: upTo.toString() };
}
