/**
 * Parte un script SQL (una migración) en sentencias, para los drivers que
 * solo ejecutan una sentencia por llamada (Android: `@capacitor-community/sqlite`
 * con `query`; su propio `execute` parte por `;\n`, quita lo que sigue a `--`
 * aunque esté dentro de un literal y cambia `end;` por `END;`).
 *
 * Respeta lo que SQLite respeta: literales '…', identificadores "…", `…` y
 * […], comentarios -- y /* *\/, y el cuerpo BEGIN … END de un CREATE TRIGGER
 * (con CASE … END dentro). Cada sentencia sale con su texto original, sin el
 * `;` final; los fragmentos vacíos o de solo comentarios se descartan.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let i = 0;
  // Palabras significativas de la sentencia en curso (en mayúsculas).
  let words: string[] = [];
  let hasContent = false;
  let caseDepth = 0;
  let lastEndClosesBody = false;

  const isTrigger = () => {
    // CREATE [TEMP|TEMPORARY] TRIGGER
    if (words[0] !== 'CREATE') return false;
    const next = words[1] === 'TEMP' || words[1] === 'TEMPORARY' ? 2 : 1;
    return words[next] === 'TRIGGER';
  };
  const inTriggerBody = () => isTrigger() && words.includes('BEGIN');

  const finish = (end: number) => {
    const text = sql.slice(start, end).trim();
    if (hasContent && text) statements.push(text);
    words = [];
    hasContent = false;
    caseDepth = 0;
    lastEndClosesBody = false;
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      const eol = sql.indexOf('\n', i);
      i = eol === -1 ? sql.length : eol + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const close = sql.indexOf('*/', i + 2);
      i = close === -1 ? sql.length : close + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      // Comilla doblada ('') dentro del literal: sigue el literal.
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      hasContent = true;
      i = j + 1;
      continue;
    }
    if (ch === '[') {
      const close = sql.indexOf(']', i + 1);
      hasContent = true;
      i = close === -1 ? sql.length : close + 1;
      continue;
    }
    if (ch === ';') {
      if (inTriggerBody() && !lastEndClosesBody) {
        // `;` entre sentencias del cuerpo del trigger.
        i++;
        continue;
      }
      finish(i);
      start = i + 1;
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < sql.length && /[A-Za-z0-9_$]/.test(sql[j])) j++;
      const word = sql.slice(i, j).toUpperCase();
      words.push(word);
      hasContent = true;
      if (inTriggerBody()) {
        if (word === 'CASE') caseDepth++;
        if (word === 'END') {
          if (caseDepth > 0) {
            caseDepth--;
            lastEndClosesBody = false;
          } else {
            lastEndClosesBody = true;
          }
        } else {
          lastEndClosesBody = false;
        }
      }
      i = j;
      continue;
    }
    if (!/\s/.test(ch)) {
      hasContent = true;
      if (inTriggerBody()) lastEndClosesBody = false;
    }
    i++;
  }
  finish(sql.length);
  return statements;
}
