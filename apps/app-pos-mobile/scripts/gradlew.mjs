// Corre el wrapper de Gradle del proyecto Android con los argumentos dados,
// en Windows (`gradlew.bat`) y en Linux/macOS (`./gradlew`). Nx ejecuta los
// comandos con cmd en Windows, y cmd no siempre busca programas en la carpeta
// actual (`NoDefaultCurrentDirectoryInExePath`): por eso la ruta va completa.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const android = join(dirname(fileURLToPath(import.meta.url)), '..', 'android');
const windows = process.platform === 'win32';
// Node exige shell para correr un .bat; entre comillas por si la ruta tiene
// espacios.
const result = spawnSync(
  windows ? `"${join(android, 'gradlew.bat')}"` : join(android, 'gradlew'),
  process.argv.slice(2),
  { cwd: android, stdio: 'inherit', shell: windows },
);
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
