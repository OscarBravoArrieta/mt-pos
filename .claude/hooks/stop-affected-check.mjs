// Hook Stop: antes de dar el trabajo por terminado, revisa el formato de los
// archivos cambiados y corre lint y pruebas de los proyectos afectados, como
// el CI. Si algo falla, Claude sigue trabajando.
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

// El mismo chequeo de formato que el CI (`nx format:check`), sobre lo que
// cambió frente a main, incluida la copia de trabajo.
const format = run('npx', ['nx', 'format:check', `--base=${base}`]);
const checks = run('npx', [
  'nx',
  'affected',
  '-t',
  'lint',
  'test',
  `--base=${base}`,
  '--output-style=static',
]);
if (format.code === 0 && checks.code === 0) process.exit(0);

const problems = [];
if (format.code !== 0) {
  problems.push(
    `nx format:check falló (el CI también fallará). Formatea con \`npx nx format:write --base=${base}\`:\n${tail(format.output, 30)}`,
  );
}
if (checks.code !== 0) {
  problems.push(`nx affected -t lint test falló:\n${tail(checks.output, 60)}`);
}
process.stdout.write(
  JSON.stringify({
    decision: 'block',
    reason: `Corrígelo antes de terminar.\n\n${problems.join('\n\n')}`,
  }),
);
