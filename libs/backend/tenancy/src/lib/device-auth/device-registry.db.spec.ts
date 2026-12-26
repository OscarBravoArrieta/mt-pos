// Pruebas de integración de `PrismaDeviceRegistry` contra el plano de control
// de prueba (docs/arquitectura.md §5, «Autenticación de la caja»). Se saltan
// si no hay CONTROL_PLANE_DATABASE_URL (por ejemplo en el CI, sin secretos).
// Cada prueba crea su propio comercio y lo borra al terminar.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createControlPlanePrisma } from '../control-plane-prisma';
import { PrismaStaleBaseClearanceStore } from '../stale-base/clear-stale-base';
import { PrismaDeviceRegistry } from './device-registry';

const envFile = join(import.meta.dirname, '../../../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const hasDatabase = Boolean(process.env['CONTROL_PLANE_DATABASE_URL']);

describe.skipIf(!hasDatabase)(
  'PrismaDeviceRegistry contra la base real',
  () => {
    const controlPlane = hasDatabase
      ? createControlPlanePrisma(process.env)
      : (undefined as never);
    const registry = hasDatabase
      ? new PrismaDeviceRegistry(controlPlane)
      : (undefined as never);
    let tenantId: string;

    beforeEach(async () => {
      const suffix = randomUUID().slice(0, 8);
      const tenant = await controlPlane.tenant.create({
        data: {
          slug: `prueba-registro-${suffix}`,
          legalName: 'Prueba del registro de cajas',
          nit: `9${Date.now()}${suffix.replace(/\D/g, '')}`.slice(0, 15),
          nitDv: '0',
          businessType: 'MINIMARKET',
          status: 'ACTIVE',
          contactEmail: 'pruebas@example.com',
        },
      });
      tenantId = tenant.id;
    });

    afterEach(async () => {
      await controlPlane.deviceRegistration.deleteMany({ where: { tenantId } });
      await controlPlane.devicePairingCode.deleteMany({ where: { tenantId } });
      await controlPlane.tenant.delete({ where: { id: tenantId } });
    });

    afterAll(async () => {
      await controlPlane?.$disconnect();
    });

    const code = (terminalId: string, codeHash: string) => ({
      tenantId,
      terminalId,
      terminalName: 'Caja prueba',
      codeHash,
      replace: false,
      createdBy: randomUUID(),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });

    it('emitir un código vence los pendientes de la terminal, no los de otras', async () => {
      const terminal = randomUUID();
      const otherTerminal = randomUUID();
      const now = new Date();
      await registry.createPairingCode(
        code(terminal, `h-${randomUUID()}`),
        now,
      );
      await registry.createPairingCode(
        code(otherTerminal, `h-${randomUUID()}`),
        now,
      );
      const lastHash = `h-${randomUUID()}`;
      await registry.createPairingCode(code(terminal, lastHash), new Date());

      const live = await controlPlane.devicePairingCode.findMany({
        where: { tenantId, expiresAt: { gt: new Date() }, usedAt: null },
        select: { terminalId: true, codeHash: true },
      });
      expect(live).toHaveLength(2);
      expect(live).toContainEqual({ terminalId: terminal, codeHash: lastHash });
      expect(live.map((c) => c.terminalId)).toContain(otherTerminal);
    });

    /**
     * Canjea los dos códigos a la vez y de verdad: otra transacción bloquea
     * sus filas, los dos canjes quedan esperando en su reclamo y se sueltan
     * solo cuando ambos esperan. Si no, uno podría terminar antes de que el
     * otro empiece y la carrera no ocurriría.
     */
    async function raceRedeems(
      hashA: string,
      hashB: string,
      expectedTerminalId?: string,
    ) {
      const redeem = (codeHash: string, credentialHash: string) =>
        registry.redeemPairingCode({
          codeHash,
          credentialHash,
          platform: 'windows',
          appVersion: '0.1.0',
          expectedTerminalId,
          now: new Date(),
        });
      let pending: Promise<Awaited<ReturnType<typeof redeem>>[]> | undefined;
      await controlPlane.$transaction(
        async (tx) => {
          await tx.$queryRaw`
            SELECT 1 FROM "DevicePairingCode"
            WHERE "codeHash" IN (${hashA}, ${hashB}) FOR UPDATE`;
          pending = Promise.all([
            redeem(hashA, 'credencial-a'),
            redeem(hashB, 'credencial-b'),
          ]);
          const deadline = Date.now() + 20_000;
          for (;;) {
            const [row] = await controlPlane.$queryRaw<{ n: bigint }[]>`
              SELECT count(*) AS n FROM pg_stat_activity
              WHERE wait_event_type = 'Lock'
                AND query LIKE '%DevicePairingCode%'
                AND datname = current_database()`;
            if (Number(row?.n ?? 0) >= 2) break;
            if (Date.now() > deadline) {
              throw new Error(
                'Los dos canjes no llegaron a esperar el bloqueo',
              );
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        },
        { timeout: 30_000 },
      );
      return pending as NonNullable<typeof pending>;
    }

    /** Uno gana, el otro es ALREADY_PAIRED, y su código no se gasta. */
    async function expectOneWinner(
      terminal: string,
      hashA: string,
      hashB: string,
      results: { outcome: string }[],
    ) {
      expect(results.map((r) => r.outcome).sort()).toEqual([
        'ALREADY_PAIRED',
        'PAIRED',
      ]);
      const winner = results[0]?.outcome === 'PAIRED' ? 'a' : 'b';
      const registration =
        await controlPlane.deviceRegistration.findUniqueOrThrow({
          where: { id: terminal },
        });
      expect(registration.credentialHash).toBe(`credencial-${winner}`);
      expect(registration.revokedAt).toBeNull();
      const loser = await controlPlane.devicePairingCode.findUniqueOrThrow({
        where: { codeHash: winner === 'a' ? hashB : hashA },
      });
      expect(loser.usedAt).toBeNull();
    }

    it('dos canjes simultáneos de una terminal sin registro: uno gana y el otro es ALREADY_PAIRED, sin pisar su credencial', async () => {
      const terminal = randomUUID();
      // Dos códigos vivos a la vez (emitidos antes de esta versión): se
      // insertan directo.
      const [hashA, hashB] = [`h-${randomUUID()}`, `h-${randomUUID()}`];
      await controlPlane.devicePairingCode.createMany({
        data: [code(terminal, hashA), code(terminal, hashB)],
      });
      const results = await raceRedeems(hashA, hashB);
      await expectOneWinner(terminal, hashA, hashB, results);
    });

    it('dos canjes simultáneos al rehabilitar una caja revocada: tampoco se pisa la credencial', async () => {
      const terminal = randomUUID();
      await controlPlane.deviceRegistration.create({
        data: {
          id: terminal,
          tenantId,
          name: 'Caja prueba',
          platform: 'windows',
          credentialHash: 'credencial-vieja',
          registeredBy: randomUUID(),
          revokedAt: new Date(),
        },
      });
      const [hashA, hashB] = [`h-${randomUUID()}`, `h-${randomUUID()}`];
      await controlPlane.devicePairingCode.createMany({
        data: [code(terminal, hashA), code(terminal, hashB)],
      });
      // La caja vuelve con su base local: presenta su terminal.
      const results = await raceRedeems(hashA, hashB, terminal);
      await expectOneWinner(terminal, hashA, hashB, results);
    });

    it('desbloqueo de base vieja: hora de la base, nunca en una caja revocada, y emparejar de nuevo lo borra', async () => {
      const terminal = randomUUID();
      await controlPlane.deviceRegistration.create({
        data: {
          id: terminal,
          tenantId,
          name: 'Caja prueba',
          platform: 'windows',
          credentialHash: 'credencial',
          registeredBy: randomUUID(),
        },
      });
      const clearances = new PrismaStaleBaseClearanceStore(controlPlane);
      const operator = randomUUID();
      const before = Date.now();
      const cleared = await clearances.clear({
        tenantId,
        deviceId: terminal,
        clearedBy: operator,
        reason: 'Falso positivo',
      });
      expect(cleared.outcome).toBe('CLEARED');
      const clearedAt =
        cleared.outcome === 'CLEARED' ? cleared.clearedAt : new Date(0);
      // La pone la base (UTC); el reloj del equipo puede diferir un poco.
      expect(Math.abs(clearedAt.getTime() - before)).toBeLessThan(60_000);
      await expect(registry.findDevice(terminal)).resolves.toMatchObject({
        staleClearedAt: clearedAt,
      });
      expect(
        await controlPlane.deviceRegistration.findUnique({
          where: { id: terminal },
          select: { staleClearedBy: true, staleClearReason: true },
        }),
      ).toEqual({ staleClearedBy: operator, staleClearReason: 'Falso positivo' });

      // Otro tenant: no la encuentra.
      await expect(
        clearances.clear({
          tenantId: randomUUID(),
          deviceId: terminal,
          clearedBy: operator,
          reason: 'x',
        }),
      ).resolves.toEqual({ outcome: 'NOT_FOUND' });

      // Revocada: no se desbloquea; al emparejarla de nuevo, el desbloqueo
      // anterior no se hereda.
      await controlPlane.deviceRegistration.update({
        where: { id: terminal },
        data: { revokedAt: new Date() },
      });
      await expect(
        clearances.clear({
          tenantId,
          deviceId: terminal,
          clearedBy: operator,
          reason: 'x',
        }),
      ).resolves.toEqual({ outcome: 'REVOKED' });
      const hash = `h-${randomUUID()}`;
      await controlPlane.devicePairingCode.create({ data: code(terminal, hash) });
      await expect(
        registry.redeemPairingCode({
          codeHash: hash,
          credentialHash: 'credencial-nueva',
          platform: 'windows',
          appVersion: '0.1.0',
          expectedTerminalId: terminal,
          now: new Date(),
        }),
      ).resolves.toMatchObject({ outcome: 'PAIRED' });
      await expect(registry.findDevice(terminal)).resolves.toMatchObject({
        staleClearedAt: null,
        revokedAt: null,
      });
    });

    it('dos emisiones simultáneas para la misma terminal dejan un solo código vivo', async () => {
      const terminal = randomUUID();
      const now = new Date();
      // Se fuerza la carrera: la prueba toma el mismo bloqueo por terminal,
      // lanza las dos emisiones y lo suelta cuando ambas esperan. Sin el
      // bloqueo en createPairingCode, las dos vencerían sin ver a la otra.
      let pending: Promise<void[]> | undefined;
      await controlPlane.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pairing:${terminal}`}))`;
          // Sin el bloqueo en createPairingCode, las dos quedarían esperando
          // en otra cosa (o en nada): se espera solo a que haya dos en
          // `advisory`, y se suelta igual al vencer el plazo.
          pending = Promise.all([
            registry.createPairingCode(
              code(terminal, `h-${randomUUID()}`),
              now,
            ),
            registry.createPairingCode(
              code(terminal, `h-${randomUUID()}`),
              now,
            ),
          ]);
          const deadline = Date.now() + 20_000;
          for (;;) {
            const [row] = await controlPlane.$queryRaw<{ n: bigint }[]>`
              SELECT count(*) AS n FROM pg_stat_activity
              WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'
                AND datname = current_database()`;
            if (Number(row?.n ?? 0) >= 2) break;
            if (Date.now() > deadline) {
              throw new Error(
                'Las dos emisiones no llegaron a esperar el bloqueo',
              );
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        },
        { timeout: 30_000 },
      );
      await (pending as NonNullable<typeof pending>);
      const live = await controlPlane.devicePairingCode.count({
        where: {
          terminalId: terminal,
          usedAt: null,
          expiresAt: { gt: new Date() },
        },
      });
      expect(live).toBe(1);
    });
  },
);
