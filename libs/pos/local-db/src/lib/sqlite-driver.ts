import type { SqlValue } from '@mt-pos/pos-sync';

/**
 * Lo mínimo que el adaptador necesita de un driver de SQLite síncrono. Lo
 * cumplen tal cual `DatabaseSync` de `node:sqlite` (pruebas, arnés) y
 * `better-sqlite3` / `better-sqlite3-multiple-ciphers` (Electron, SQLCipher).
 * Así esta librería sigue siendo `platform:agnostic`.
 */
export interface SqliteStatement {
  run(...params: SqlValue[]): unknown;
  all(...params: SqlValue[]): unknown[];
}

export interface SqliteDriver {
  exec(sql: string): unknown;
  prepare(sql: string): SqliteStatement;
}
