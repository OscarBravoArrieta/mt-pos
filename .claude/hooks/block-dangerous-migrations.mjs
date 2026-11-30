// Hook PreToolUse (Edit|Write): bloquea SQL de migración que rompe a las cajas
// con versiones anteriores (CLAUDE.md, regla 12: expand/contract).
//
// Aplica a los .sql dentro de una carpeta `migrations/` (Prisma y SQLite local).
// Un paso *contract* legítimo, después de que todas las cajas dejaron de usar
// la columna, se marca en el archivo con: `-- contract-step: <motivo>`.
import { existsSync, readFileSync } from 'node:fs';
import { normalizePath, readHookInput } from './lib.mjs';

const input = await readHookInput();
const file = normalizePath(input.tool_input?.file_path);
if (!/\/migrations\/.*\.sql$/i.test(file)) process.exit(0);

const incoming =
  input.tool_input?.content ?? input.tool_input?.new_string ?? '';
const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
if (/--\s*contract-step:\s*\S/i.test(`${current}\n${incoming}`))
  process.exit(0);

// Se revisa el SQL sin comentarios de línea.
const sql = incoming.replace(/--.*$/gm, '');
const rules = [
  [/\bDROP\s+COLUMN\b/i, 'DROP COLUMN'],
  [/\bDROP\s+TABLE\b/i, 'DROP TABLE'],
  [/\bRENAME\s+(COLUMN\s+)?["`\w]+\s+TO\b|\bRENAME\s+TO\b/i, 'RENAME'],
  [
    /\bALTER\s+COLUMN\s+["`\w]+\s+(SET\s+DATA\s+)?TYPE\b/i,
    'cambio de tipo de columna',
  ],
];
const found = rules.filter(([re]) => re.test(sql)).map(([, name]) => name);
if (found.length === 0) process.exit(0);

process.stderr.write(
  [
    `Migración bloqueada (${found.join(', ')}) en ${file}.`,
    'Regla 12 de CLAUDE.md: hay cajas offline con versiones anteriores, así que no se renombra ni se borra en un solo paso.',
    'Haz expand/contract: 1) agrega la columna nueva y escribe en ambas; 2) cuando ninguna caja use la vieja, bórrala en una migración aparte.',
    'Si este archivo ya es ese paso contract, agrega al SQL un comentario `-- contract-step: <motivo>` y vuelve a intentarlo.',
  ].join('\n') + '\n',
);
process.exit(2);
