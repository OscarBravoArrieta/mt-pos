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
  runLocalMigrationsAsync,
} from '@mt-pos/pos-local-db';
import {
  CapacitorSQLite,
  SQLiteConnection,
} from '@capacitor-community/sqlite';
import { capacitorSqliteDriver } from './capacitor-sqlite-driver';
import {
  MOBILE_DATABASE_NAME,
  MobileDatabaseError,
  connectMobileDatabase,
  reopenMobileDatabase,
  type MobileSqliteConnection,
} from './mobile-connection';

export {
  MOBILE_DATABASE_NAME,
  MobileDatabaseError,
} from './mobile-connection';

export interface MobileLocalDatabase {
  readonly db: AsyncSqliteLocalDatabase;
  close(): Promise<void>;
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
  const migrations = await Promise.all(
    LOCAL_MIGRATION_FILES.map(async ({ version, file }) => ({
      version,
      sql: await options.loadMigration(file),
    })),
  );

  let connection: MobileSqliteConnection | null = null;
  try {
    connection = await connectMobileDatabase(sqlite);
    const driver = capacitorSqliteDriver(connection, {
      // Conexión dañada tras un COMMIT fallido: se cierra (el plugin deshace
      // lo abierto) y se abre otra igual.
      reopen: (reason, signal) => reopenMobileDatabase(sqlite, reason, signal),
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
