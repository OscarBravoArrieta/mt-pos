/**
 * Conexión de la caja Android con `@capacitor-community/sqlite`: abrirla
 * (llave verificada y PRAGMA) y reabrirla tras un COMMIT fallido
 * (docs/specs/dispositivos.md, «Conexión tras un COMMIT fallido»).
 *
 * Separado de `open-mobile-database.ts` para probarlo sin el plugin: recibe
 * lo que usa de él como interfaz.
 */
import { configureConnectionAsync } from '@mt-pos/pos-local-db';
import {
  capacitorSqliteDriver,
  type CapacitorSqliteConnection,
  type ReopenReason,
} from './capacitor-sqlite-driver';

/** Nombre de la base en el plugin (archivo `cajaSQLite.db`). */
export const MOBILE_DATABASE_NAME = 'caja';

export class MobileDatabaseError extends Error {
  override readonly name = 'MobileDatabaseError';
}

/**
 * Corta una reapertura vencida. Sin `AbortSignal.throwIfAborted`, que pide un
 * WebView más nuevo (Chrome 100).
 */
function stopIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new MobileDatabaseError('Reapertura vencida: no sigue');
  }
}

/** Lo que se usa de `SQLiteDBConnection` del plugin. */
export interface MobileSqliteConnection extends CapacitorSqliteConnection {
  open(): Promise<unknown>;
}

/**
 * Lo que se usa de `SQLiteConnection` del plugin. Ojo: el plugin identifica
 * la conexión por su nombre, no por el objeto: un objeto viejo opera sobre la
 * conexión que esté registrada con ese nombre.
 */
export interface MobileSqlitePlugin {
  createConnection(
    database: string,
    encrypted: boolean,
    mode: string,
    version: number,
    readonly: boolean,
  ): Promise<MobileSqliteConnection>;
  closeConnection(database: string, readonly: boolean): Promise<unknown>;
}

/**
 * Conexión abierta, con la llave verificada y los PRAGMA de la conexión.
 * Si la nativa quedó registrada («already exists»), se cierra (con rollback
 * de lo que tuviera abierto) y se intenta una vez más.
 *
 * Con `signal` (reapertura), se revisa antes de cada llamada al plugin: una
 * reapertura vencida que siguiera podría cerrar o reconfigurar la conexión
 * de la siguiente, que lleva el mismo nombre.
 */
export async function connectMobileDatabase(
  sqlite: MobileSqlitePlugin,
  signal?: AbortSignal,
): Promise<MobileSqliteConnection> {
  const step = <T>(work: () => Promise<T>): Promise<T> => {
    stopIfAborted(signal);
    return work();
  };
  const create = () =>
    sqlite.createConnection(MOBILE_DATABASE_NAME, true, 'secret', 1, false);
  let opened: MobileSqliteConnection;
  try {
    opened = await step(create);
  } catch (error) {
    if (signal?.aborted) throw error;
    await step(() => sqlite.closeConnection(MOBILE_DATABASE_NAME, false)).catch(
      () => undefined,
    );
    opened = await step(create);
  }
  await step(() => opened.open());
  const plain = capacitorSqliteDriver(opened);
  // Con una llave equivocada, la primera lectura falla.
  await step(() => plain.all('SELECT count(*) AS n FROM sqlite_master', []));
  await step(() => configureConnectionAsync(plain));
  stopIfAborted(signal);
  return opened;
}

const REOPEN_MESSAGES: Record<ReopenReason['cause'], string> = {
  'commit-failed': '[local-db] se reabre la conexión tras un COMMIT fallido',
  'begin-failed': '[local-db] se reabre la conexión: el BEGIN falló',
  'call-timed-out':
    '[local-db] se reabre la conexión: el plugin no respondió a tiempo',
};

/**
 * `reopen` del driver: cierra la conexión (el plugin deshace lo abierto) y
 * abre otra igual. Se detiene si `signal` se aborta (la reapertura venció).
 */
export async function reopenMobileDatabase(
  sqlite: MobileSqlitePlugin,
  reason: ReopenReason,
  signal: AbortSignal,
): Promise<MobileSqliteConnection> {
  // El mensaje de SQLite no lleva datos de la venta ni la llave.
  console.warn(
    REOPEN_MESSAGES[reason.cause],
    reason.error instanceof Error ? reason.error.message : '',
  );
  stopIfAborted(signal);
  await sqlite
    .closeConnection(MOBILE_DATABASE_NAME, false)
    .catch(() => undefined);
  return connectMobileDatabase(sqlite, signal);
}
