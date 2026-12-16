import { DatabaseSync } from 'node:sqlite';
import { loadLocalMigrations } from '../testing';
import { splitSqlStatements } from './split-sql';

/** Esquema completo (tablas, índices, triggers) de una base. */
function schemaOf(db: DatabaseSync): unknown[] {
  return db
    .prepare(
      'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name',
    )
    .all();
}

describe('splitSqlStatements', () => {
  it('las migraciones reales, sentencia por sentencia, dejan el mismo esquema que exec', () => {
    const whole = new DatabaseSync(':memory:');
    const split = new DatabaseSync(':memory:');
    for (const migration of loadLocalMigrations()) {
      whole.exec(migration.sql);
      for (const statement of splitSqlStatements(migration.sql)) {
        // Una sola sentencia por llamada, como `query` en Android.
        split.prepare(statement).run();
      }
    }
    expect(schemaOf(split)).toEqual(schemaOf(whole));
    expect(schemaOf(split).length).toBeGreaterThan(10);
  });

  it('no parte dentro de literales, identificadores ni comentarios', () => {
    const sql = [
      "INSERT INTO t (a) VALUES ('uno; -- no es comentario');",
      '-- comentario con ; adentro',
      'INSERT INTO "t;x" (a) VALUES (\'it\'\'s; dos\');',
      '/* bloque ; con punto y coma */ SELECT [col;umna] FROM `t;y`;',
    ].join('\n');
    expect(splitSqlStatements(sql)).toEqual([
      "INSERT INTO t (a) VALUES ('uno; -- no es comentario')",
      '-- comentario con ; adentro\nINSERT INTO "t;x" (a) VALUES (\'it\'\'s; dos\')',
      '/* bloque ; con punto y coma */ SELECT [col;umna] FROM `t;y`',
    ]);
  });

  it('mantiene entero el cuerpo de un trigger, con CASE … END dentro', () => {
    const sql = `CREATE TABLE t (a INTEGER, b TEXT);
CREATE TEMP TRIGGER t_ins AFTER INSERT ON t
BEGIN
  UPDATE t SET b = CASE WHEN NEW.a > 0 THEN 'pos;itivo' ELSE 'otro' END WHERE rowid = NEW.rowid;
  SELECT CASE WHEN NEW.a > 100 THEN RAISE(ABORT, 'grande') END;
end;
INSERT INTO t (a) VALUES (1);`;
    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(3);
    expect(statements[1]).toMatch(/^CREATE TEMP TRIGGER[\s\S]*end$/);

    const db = new DatabaseSync(':memory:');
    for (const s of statements) db.prepare(s).run();
    expect(db.prepare('SELECT a, b FROM t').all()).toEqual([
      { a: 1, b: 'pos;itivo' },
    ]);
  });

  it('descarta fragmentos vacíos o de solo comentarios', () => {
    expect(splitSqlStatements(' ;\n-- nada\n;/* nada */')).toEqual([]);
    expect(splitSqlStatements('SELECT 1')).toEqual(['SELECT 1']);
  });
});
