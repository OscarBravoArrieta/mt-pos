// Pruebas de integración de `PrismaUserRegistry.reissueRefreshToken` contra el
// plano de control de prueba (docs/arquitectura.md §5, «Login de app-admin»:
// respuesta perdida). Se saltan si no hay CONTROL_PLANE_DATABASE_URL (por
// ejemplo en el CI, sin secretos). Cada prueba crea su propia persona y la
// borra al terminar.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createControlPlanePrisma } from '../control-plane-prisma';
import { type NewRefreshToken, PrismaUserRegistry } from './user-registry';

const envFile = join(import.meta.dirname, '../../../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const hasDatabase = Boolean(process.env['CONTROL_PLANE_DATABASE_URL']);

describe.skipIf(!hasDatabase)(
  'PrismaUserRegistry contra la base real',
  () => {
    const controlPlane = hasDatabase
      ? createControlPlanePrisma(process.env)
      : (undefined as never);
    const registry = hasDatabase
      ? new PrismaUserRegistry(controlPlane)
      : (undefined as never);
    let userId: string;
    let familyId: string;

    beforeEach(async () => {
      const user = await controlPlane.platformUser.create({
        data: {
          email: `prueba-refresh-${randomUUID()}@example.com`,
          passwordHash: '!',
          name: 'Prueba del refresh token',
        },
      });
      userId = user.id;
      familyId = randomUUID();
    });

    afterEach(async () => {
      await controlPlane.refreshToken.deleteMany({ where: { userId } });
      await controlPlane.platformUser.delete({ where: { id: userId } });
    });

    afterAll(async () => {
      await controlPlane?.$disconnect();
    });

    const token = (): NewRefreshToken => ({
      id: randomUUID(),
      userId,
      familyId,
      tokenHash: `h-${randomUUID()}`,
      tenantId: null,
      persistent: false,
      expiresAt: new Date(Date.now() + 60 * 60_000),
    });

    /** Un token ya rotado (`presented`) y su sucesor sin usar (`unused`). */
    async function rotatedPair() {
      const presented = token();
      const unused = token();
      await registry.createRefreshToken(presented);
      expect(
        await registry.rotateRefreshToken(presented.id, unused, new Date()),
      ).toBe(true);
      return { presented, unused };
    }

    const row = (id: string) =>
      controlPlane.refreshToken.findUnique({
        where: { id },
        select: { revokedAt: true, replacedById: true },
      });

    it('anula el sucesor sin usar y vuelve a rotar el token presentado', async () => {
      const { presented, unused } = await rotatedPair();
      const next = token();
      const now = new Date(Date.now() + 60_000);
      expect(
        await registry.reissueRefreshToken(presented.id, unused.id, next, now),
      ).toBe(true);
      const annulled = await row(unused.id);
      expect(annulled?.revokedAt).not.toBeNull();
      expect(annulled?.replacedById).toBeNull();
      // El presentado cuenta como rotado ahora (margen de las dos pestañas y
      // ventana de recuperación).
      expect(await row(presented.id)).toEqual({
        revokedAt: now,
        replacedById: next.id,
      });
      expect((await row(next.id))?.revokedAt).toBeNull();
    });

    it('si el sucesor ya se usó, no recupera nada', async () => {
      const { presented, unused } = await rotatedPair();
      expect(
        await registry.rotateRefreshToken(unused.id, token(), new Date()),
      ).toBe(true);
      const next = token();
      expect(
        await registry.reissueRefreshToken(
          presented.id,
          unused.id,
          next,
          new Date(),
        ),
      ).toBe(false);
      expect(await row(next.id)).toBeNull();
      expect((await row(presented.id))?.replacedById).toBe(unused.id);
    });

    it('recuperar y rotar el mismo sucesor a la vez: gana uno y el otro no deja rastro', async () => {
      const { presented, unused } = await rotatedPair();
      const reissued = token();
      const rotated = token();
      let pending: Promise<[boolean, boolean]> | undefined;
      // Retiene la fila del sucesor hasta que las dos peticiones esperen por
      // ella; al soltarla, una la encuentra ya tomada.
      await controlPlane.$transaction(
        async (tx) => {
          await tx.$queryRaw`
            SELECT 1 FROM "RefreshToken" WHERE id = ${unused.id}::uuid
            FOR UPDATE`;
          pending = Promise.all([
            registry.reissueRefreshToken(
              presented.id,
              unused.id,
              reissued,
              new Date(),
            ),
            registry.rotateRefreshToken(unused.id, rotated, new Date()),
          ]);
          const deadline = Date.now() + 20_000;
          for (;;) {
            const [waiting] = await controlPlane.$queryRaw<{ n: bigint }[]>`
              SELECT count(*) AS n FROM pg_stat_activity
              WHERE wait_event_type = 'Lock'
                AND query LIKE '%RefreshToken%'
                AND datname = current_database()`;
            if (Number(waiting?.n ?? 0) >= 2) break;
            if (Date.now() > deadline) {
              throw new Error('Las dos peticiones no llegaron a esperar');
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        },
        { timeout: 30_000 },
      );
      const [reissueWon, rotateWon] = await (pending as NonNullable<
        typeof pending
      >);
      expect([reissueWon, rotateWon].filter(Boolean)).toHaveLength(1);
      const loser = reissueWon ? rotated : reissued;
      const winner = reissueWon ? reissued : rotated;
      expect(await row(loser.id)).toBeNull();
      expect((await row(winner.id))?.revokedAt).toBeNull();
      expect((await row(presented.id))?.replacedById).toBe(
        reissueWon ? reissued.id : unused.id,
      );
      expect((await row(unused.id))?.replacedById).toBe(
        reissueWon ? null : rotated.id,
      );
    }, 60_000);
  },
);
