// Corre el wrapper de Gradle del proyecto Android con los argumentos dados,
// en Windows (`gradlew.bat`) y en Linux/macOS (`./gradlew`). Nx ejecuta los
// comandos con cmd en Windows, y cmd no siempre busca programas en la carpeta
// actual (`NoDefaultCurrentDirectoryInExePath`): por eso la ruta va completa.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const android = join(dirname(fileURLToPath(import.meta.url)), '..', 'android');
const args = process.argv.slice(2);

let result;
if (process.platform === 'win32') {
  // Node exige shell para correr un .bat, y con shell no acepta la lista de
  // argumentos (DEP0190: los concatena sin escapar). Se arma una sola línea,
  // con cada parte entre comillas; solo se aceptan tareas y opciones de
  // Gradle, sin caracteres que cmd interprete.
  const unsafe = args.find((a) => !/^[\w.:=/@+-]+$/.test(a));
  if (unsafe !== undefined) {
    console.error(`Argumento de Gradle no permitido: ${unsafe}`);
    process.exit(1);
  }
  const line = [join(android, 'gradlew.bat'), ...args]
    .map((part) => `"${part}"`)
    .join(' ');
  result = spawnSync(line, { cwd: android, stdio: 'inherit', shell: true });
} else {
  result = spawnSync(join(android, 'gradlew'), args, {
    cwd: android,
    stdio: 'inherit',
  });
}
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
