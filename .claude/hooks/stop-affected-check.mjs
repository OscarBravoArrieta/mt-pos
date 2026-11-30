// Hook Stop: antes de dar el trabajo por terminado, corre lint y pruebas de
// los proyectos afectados. Si algo falla, Claude sigue trabajando.
import { readHookInput, run, tail } from './lib.mjs';

const input = await readHookInput();
// Segundo intento seguido: no se bloquea otra vez para evitar un ciclo.
if (input.stop_hook_active) process.exit(0);

const base = ['main', 'origin/main'].find(
  (ref) => run('git', ['rev-parse', '--verify', '--quiet', ref]).code === 0,
);
if (!base) process.exit(0);

// Sin cambios frente a main ni en la copia de trabajo: nada que revisar.
const dirty = run('git', ['status', '--porcelain']).output.trim() !== '';
const ahead = run('git', [
  'rev-list',
  '--count',
  `${base}..HEAD`,
]).output.trim();
if (!dirty && ahead === '0') process.exit(0);

const { code, output } = run('npx', [
  'nx',
  'affected',
  '-t',
  'lint',
  'test',
  `--base=${base}`,
  '--output-style=static',
]);
if (code === 0) process.exit(0);

process.stdout.write(
  JSON.stringify({
    decision: 'block',
    reason: `nx affected -t lint test falló. Corrígelo antes de terminar:\n${tail(output, 60)}`,
  }),
);
