/**
 * Base local de la caja Android: SQLite cifrado con SQLCipher a través de
 * `@capacitor-community/sqlite` (docs/arquitectura.md §2).
 *
 * La frase de paso la genera la caja (32 bytes aleatorios) y la guarda el
 * plugin en almacenamiento cifrado con una llave del Android Keystore
 * (regla 13). No sale del teléfono ni pasa por el código de la interfaz
 * después de guardarse.
 *
 * Si ya existe una base pero la frase de paso no está (datos de la app
 * restaurados a medias), no se crea otra: la caja se queda sin sync
 * (`local-db`) y soporte decide (offline.md §6), igual que en escritorio.
 */
import {
  AsyncSqliteLocalDatabase,
  LOCAL_MIGRATION_FILES,
  configureConnectionAsync,
  runLocalMigrationsAsync,
} from '@mt-pos/pos-local-db';
import {
  CapacitorSQLite,
  SQLiteConnection,
  type SQLiteDBConnection,
} from '@capacitor-community/sqlite';
import { capacitorSqliteDriver } from './capacitor-sqlite-driver';

/** Nombre de la base en el plugin (archivo `cajaSQLite.db`). */
export const MOBILE_DATABASE_NAME = 'caja';

export interface MobileLocalDatabase {
  readonly db: AsyncSqliteLocalDatabase;
  close(): Promise<void>;
}

export class MobileDatabaseError extends Error {
  override readonly name = 'MobileDatabaseError';
}

/** 32 bytes aleatorios en hexadecimal (WebCrypto del WebView). */
function newPassphrase(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function openMobileLocalDatabase(options: {
  /** Lee un .sql de libs/pos/local-db/migrations (copiados al build). */
  readonly loadMigration: (file: string) => Promise<string>;
}): Promise<MobileLocalDatabase> {
  const sqlite = new SQLiteConnection(CapacitorSQLite);
  const secretStored = (await sqlite.isSecretStored()).result === true;
  const exists =
    (await sqlite.isDatabase(MOBILE_DATABASE_NAME)).result === true;
  if (!secretStored) {
    if (exists) {
      throw new MobileDatabaseError(
        'La base local existe pero su llave no está en el almacén del sistema',
      );
    }
    await sqlite.setEncryptionSecret(newPassphrase());
  }

  // Tras recargar el WebView, el lado nativo puede conservar la conexión
  // (y una transacción a medias): se cierran las que JS ya no conoce. Al
  // cerrar, el plugin hace rollback de lo que estuviera abierto.
  await sqlite.checkConnectionsConsistency().catch((error: unknown) => {
    console.warn('[local-db] no se verificaron las conexiones nativas', error);
  });
  const create = () =>
    sqlite.createConnection(MOBILE_DATABASE_NAME, true, 'secret', 1, false);

  const migrations = await Promise.all(
    LOCAL_MIGRATION_FILES.map(async ({ version, file }) => ({
      version,
      sql: await options.loadMigration(file),
    })),
  );

  /**
   * Conexión abierta, con la llave verificada y los PRAGMA de la conexión.
   * Si la nativa quedó registrada («already exists»), se cierra (con
   * rollback de lo que tuviera abierto) y se intenta una vez más.
   */
  const connect = async (): Promise<SQLiteDBConnection> => {
    let opened: SQLiteDBConnection;
    try {
      opened = await create();
    } catch {
      await sqlite
        .closeConnection(MOBILE_DATABASE_NAME, false)
        .catch(() => undefined);
      opened = await create();
    }
    await opened.open();
    const plain = capacitorSqliteDriver(opened);
    // Con una llave equivocada, la primera lectura falla.
    await plain.all('SELECT count(*) AS n FROM sqlite_master', []);
    await configureConnectionAsync(plain);
    return opened;
  };

  let connection: SQLiteDBConnection | null = null;
  try {
    connection = await connect();
    const driver = capacitorSqliteDriver(connection, {
      // Conexión dañada tras un COMMIT fallido: se cierra (el plugin deshace
      // lo abierto) y se abre otra igual.
      reopen: async (reason) => {
        // El mensaje de SQLite no lleva datos de la venta ni la llave.
        console.warn(
          reason.cause === 'commit-failed'
            ? '[local-db] se reabre la conexión tras un COMMIT fallido'
            : '[local-db] se reabre la conexión: el BEGIN falló',
          reason.error instanceof Error ? reason.error.message : '',
        );
        await sqlite
          .closeConnection(MOBILE_DATABASE_NAME, false)
          .catch(() => undefined);
        return connect();
      },
    });
    await runLocalMigrationsAsync(driver, migrations);
    // Sin rastreador de contexto: el WebView no tiene AsyncLocalStorage. Una
    // transacción anidada se corta por tiempo (contrato, punto 2).
    const db = new AsyncSqliteLocalDatabase(driver);
    return {
      db,
      close: async () => {
        await sqlite.closeConnection(MOBILE_DATABASE_NAME, false);
      },
    };
  } catch (error) {
    if (connection) {
      await sqlite
        .closeConnection(MOBILE_DATABASE_NAME, false)
        .catch(() => undefined);
    }
    throw error;
  }
}
