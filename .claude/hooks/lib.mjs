// Utilidades compartidas de los hooks de Claude Code (ver docs/claude-code.md).
import { spawnSync } from 'node:child_process';

/** Lee el JSON que Claude Code envía por stdin. */
export async function readHookInput() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  return raw.trim() ? JSON.parse(raw) : {};
}

/** Ejecuta un comando en la raíz del proyecto y devuelve código y salida. */
export function run(command, args) {
  // npx es un .cmd en Windows y necesita shell; ahí se citan los argumentos.
  const shell = process.platform === 'win32';
  const quote = (a) => (/[\s"]/.test(a) ? `"${a.replaceAll('"', '\\"')}"` : a);
  const result = spawnSync(
    shell ? [command, ...args].map(quote).join(' ') : command,
    shell ? [] : args,
    {
      cwd: process.env.CLAUDE_PROJECT_DIR ?? process.cwd(),
      encoding: 'utf8',
      shell,
      maxBuffer: 50 * 1024 * 1024,
    },
  );
  return {
    code: result.status ?? 1,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

/** Últimas líneas de una salida larga, para no inundar el contexto. */
export function tail(text, lines = 40) {
  return text.trimEnd().split(/\r?\n/).slice(-lines).join('\n');
}

/** Ruta con barras normales, para comparar igual en Windows y Linux. */
export function normalizePath(path) {
  return (path ?? '').replaceAll('\\', '/');
}
