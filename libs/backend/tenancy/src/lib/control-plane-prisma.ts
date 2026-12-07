/**
 * Cliente Prisma de la base central (plano de control). Uno solo por proceso:
 * a diferencia de los tenants, es una sola base. La URL sale de
 * `CONTROL_PLANE_DATABASE_URL` (regla 13); solo esta librería la lee (regla 7).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient as ControlPlanePrismaClient } from '../generated/control-plane/client';
import { withVerifiedSsl } from './tenant-connection';

export type { ControlPlanePrismaClient };

export function createControlPlanePrisma(
  env: Readonly<Record<string, string | undefined>>,
): ControlPlanePrismaClient {
  const url = env['CONTROL_PLANE_DATABASE_URL']?.trim();
  if (!url) {
    throw new Error('Falta CONTROL_PLANE_DATABASE_URL (ver .env.example)');
  }
  // En desarrollo local (Docker) no hay TLS; en cualquier otro host se exige.
  const connectionString = isLocalHost(url) ? url : withVerifiedSsl(url);
  return new ControlPlanePrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });
}

function isLocalHost(url: string): boolean {
  const { hostname } = new URL(url);
  return (
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
  );
}
