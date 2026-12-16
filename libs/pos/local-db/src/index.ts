// Base local de la caja: adaptador de LocalDatabase sobre SQLite y migraciones.
// Sin driver concreto (platform:agnostic): cada envoltorio pasa el suyo.
export type { SqliteDriver, SqliteStatement } from './lib/sqlite-driver';
export {
  syncDriverAsAsync,
  type AsyncSqliteDriver,
} from './lib/async-sqlite-driver';
export {
  AsyncSqliteLocalDatabase,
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
  configureConnectionAsync,
  runLocalMigrations,
  runLocalMigrationsAsync,
  type LocalMigration,
} from './lib/migrations';
export { splitSqlStatements } from './lib/split-sql';
