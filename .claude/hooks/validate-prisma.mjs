// Hook PostToolUse (Edit|Write): después de editar un .prisma, corre
// `prisma format` y `prisma validate`. Si falla, Claude ve el error y lo corrige.
import { normalizePath, readHookInput, run, tail } from './lib.mjs';

const input = await readHookInput();
const file = normalizePath(input.tool_input?.file_path);
if (!file.endsWith('.prisma')) process.exit(0);

for (const step of ['format', 'validate']) {
  const { code, output } = run('npx', ['prisma', step, '--schema', file]);
  if (code !== 0) {
    process.stderr.write(
      `prisma ${step} falló para ${file}. Corrige el esquema:\n${tail(output)}\n`,
    );
    process.exit(2);
  }
}
