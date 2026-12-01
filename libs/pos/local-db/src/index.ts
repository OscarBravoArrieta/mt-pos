// Base local de la caja: adaptador de LocalDatabase sobre SQLite y migraciones.
// Sin driver concreto (platform:agnostic): cada envoltorio pasa el suyo.
export type { SqliteDriver, SqliteStatement } from './lib/sqlite-driver';
export {
  NestedTransactionError,
  SqliteLocalDatabase,
  TransactionAbortedError,
  TransactionTimeoutError,
  type SqliteLocalDatabaseOptions,
  type TransactionContextTracker,
} from './lib/sqlite-local-database';
export {
  LOCAL_MIGRATION_FILES,
  configureConnection,
  runLocalMigrations,
  type LocalMigration,
} from './lib/migrations';
