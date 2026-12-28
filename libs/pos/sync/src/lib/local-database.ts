/**
 * Puerto de la base local de la caja (SQLite + SQLCipher). Lo implementa cada
 * envoltorio: `better-sqlite3` en Electron y `@capacitor-community/sqlite` en
 * Android. Esta librería no conoce ningún driver (`platform:agnostic`).
 *
 * ## Contrato que todo adaptador debe cumplir
 *
 * Las pruebas de `outbox.spec.ts` lo verifican con un adaptador sobre
 * `node:sqlite`; cada adaptador real debe pasar las mismas pruebas.
 *
 * 1. **Un `tx` nuevo por transacción.** Cada llamada a `transaction()` crea
 *    su propio `LocalTransaction`. Después del commit o del rollback, ese `tx`
 *    queda cerrado y cualquier uso lanza un error: un `tx` guardado no escribe
 *    fuera de su transacción (regla 4).
 *    Quien escribe `work` hace `await` de **cada** operación. Un
 *    `appendToOutbox` sin `await` que falle deja la venta guardada sin su
 *    evento. Por eso el adaptador (`AsyncSqliteLocalDatabase`) ejecuta las
 *    operaciones de un `tx` en el orden en que se pidieron, espera las que
 *    estén en vuelo antes del commit y hace rollback si alguna falló. Esa
 *    espera solo alcanza lo que se pide en el mismo turno del bucle de
 *    eventos: lo que llegue después del commit se rechaza. La garantía real es
 *    `@typescript-eslint/no-floating-promises`, activa en `libs/pos/*`
 *    (`posAsyncSafetyConfig` en eslint.config.mjs).
 *    **Una sentencia que falla deshace la transacción**, aunque `work` atrape
 *    el error y siga: el adaptador ya la registró como falla y hace rollback
 *    al final. Para «insertar si no existe», usa SQL (`INSERT … ON CONFLICT DO
 *    NOTHING`), no un `try`/`catch` alrededor de la sentencia.
 * 2. **Transacciones en serie.** Si llega una `transaction()` mientras otra
 *    está abierta, espera su turno (cola o mutex en el adaptador). Nunca falla
 *    por «transacción dentro de otra» y nunca se anida en la transacción
 *    ajena: el worker de sync y el cobro pueden coincidir.
 *    La cola es por instancia: hay **una sola instancia por archivo** de
 *    base. Dos instancias sobre el mismo archivo no se coordinan, y una venta
 *    reintentada con el mismo `saleId` fallaría con la llave primaria en vez
 *    de devolverse como ya cerrada (ventas idempotentes, docs/arquitectura.md §5).
 *    **No se anidan:** `work` no llama a `transaction()`; quedaría esperando
 *    detrás de sí misma. El adaptador real debe detectarlo y lanzar un error
 *    (en Node y Electron, con `AsyncLocalStorage`; el WebView de Android no lo
 *    tiene y ahí lo corta el tiempo máximo), y aplicar un tiempo máximo por
 *    transacción (unos segundos) con rollback, para que un `work` que nunca
 *    termina no congele la caja.
 *    Sin detector (Android), cuando una transacción vence se rechazan las que
 *    se encolaron mientras estaba abierta: podían ser su anidada, y no deben
 *    confirmar su parte después del rollback de la externa. Las transacciones
 *    del ciclo de sync se marcan `{ background: true }`: su código nunca anida
 *    (lo prueban sus pruebas, que corren con detector), así que si vencen no
 *    arrastran al cobro que esperaba detrás de ellas.
 * 3. **El adaptador controla la transacción.** `execute` y `query` reciben una
 *    sola sentencia y rechazan `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`,
 *    `RELEASE` y `END`, aunque vengan tras un comentario o un `;`. El driver se
 *    llama sin su transacción propia (en `@capacitor-community/sqlite`, todo
 *    pasa por `query` dentro de `beginTransaction`/`commitTransaction`; ver
 *    `libs/pos/mobile-runtime`).
 * 4. **Decimales como `TEXT`.** Dinero, cantidades y tarifas se guardan y se
 *    leen como `string`, nunca como `REAL` (ver docs/specs/motor-impuestos.md §3).
 * 5. **Nada de red ni hardware dentro de `work`.** La impresión se encola en
 *    `print_job` después del commit de la venta, en otra transacción: un fallo
 *    al armar el tiquete no la deshace (docs/specs/hardware.md §4).
 */

/** Valores que se pasan como parámetros a SQLite. Decimales como `string` (TEXT). */
export type SqlValue = string | number | null;

/** Una fila leída de SQLite, columna por columna. */
export type SqlRow = Readonly<Record<string, SqlValue>>;

/**
 * Una transacción abierta. Solo se obtiene dentro de
 * `LocalDatabase.transaction`, y deja de servir al terminar esa transacción.
 */
export interface LocalTransaction {
  execute(sql: string, params: readonly SqlValue[]): Promise<void>;
  /**
   * Lectura dentro de la misma transacción. Por ejemplo, tomar el consecutivo
   * DIAN de `numbering_cursor` junto con la venta (regla 6):
   * `UPDATE numbering_cursor SET next_number = next_number + 1 ... RETURNING ...`.
   */
  query<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[],
  ): Promise<readonly T[]>;
}

export interface LocalDatabase {
  /**
   * Ejecuta `work` dentro de una transacción: si `work` termina, se hace
   * commit; si lanza, rollback y el error se propaga. Todo lo escrito con el
   * `tx` recibido (incluido el outbox) se confirma o se descarta junto.
   */
  transaction<T>(
    work: (tx: LocalTransaction) => Promise<T>,
    options?: TransactionOptions,
  ): Promise<T>;
}

export interface TransactionOptions {
  /**
   * Transacción del ciclo de sync (push, pull, estado), no de una acción del
   * cajero. Su `work` nunca abre otra transacción, así que si vence por tiempo
   * no se rechazan las transacciones encoladas durante ella (contrato, punto 2).
   */
  readonly background?: boolean;
}

/** Opciones de las transacciones del ciclo de sync. */
export const BACKGROUND_TRANSACTION: TransactionOptions = { background: true };

/**
 * Sentencias de control de transacción que solo puede emitir el adaptador.
 * Detecta la sentencia al inicio o después de un `;`, aunque la precedan
 * espacios o comentarios (`-- ...` o `/* ... *\/`).
 */
export const TRANSACTION_CONTROL =
  /(?:^|;)(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|END)\b/i;
