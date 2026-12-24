/**
 * Desbloquea una caja marcada como base vieja con el plano de control real.
 * Variable: `CONTROL_PLANE_DATABASE_URL`.
 */
import { createControlPlanePrisma } from '../control-plane-prisma';
import {
  clearStaleBase,
  type ClearStaleBaseInput,
  type ClearStaleBaseReport,
  PrismaStaleBaseClearanceStore,
} from './clear-stale-base';

type Env = Readonly<Record<string, string | undefined>>;

export async function clearStaleBaseFromEnv(
  env: Env,
  input: ClearStaleBaseInput,
): Promise<ClearStaleBaseReport> {
  const controlPlane = createControlPlanePrisma(env);
  try {
    return await clearStaleBase(
      new PrismaStaleBaseClearanceStore(controlPlane),
      input,
    );
  } finally {
    await controlPlane.$disconnect();
  }
}
