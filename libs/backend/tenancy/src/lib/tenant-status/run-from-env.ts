/**
 * Suspende o reactiva un comercio con el plano de control real.
 * Variable: `CONTROL_PLANE_DATABASE_URL`.
 */
import { createControlPlanePrisma } from '../control-plane-prisma';
import {
  PrismaTenantStatusStore,
  setTenantStatus,
  type SetTenantStatusInput,
  type TenantStatusReport,
} from './tenant-status';

type Env = Readonly<Record<string, string | undefined>>;

export async function setTenantStatusFromEnv(
  env: Env,
  input: SetTenantStatusInput,
): Promise<TenantStatusReport> {
  const controlPlane = createControlPlanePrisma(env);
  try {
    return await setTenantStatus(
      new PrismaTenantStatusStore(controlPlane),
      input,
    );
  } finally {
    await controlPlane.$disconnect();
  }
}
