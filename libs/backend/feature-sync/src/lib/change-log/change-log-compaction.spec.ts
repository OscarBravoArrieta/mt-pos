// Pruebas sin base (corren en el CI) de la compactación de la bitácora:
// - La regla de agrupación `(entity, entityId, branchId)` frente al
//   `SyncPullService` real, sobre una bitácora en memoria con historias al
//   azar (semilla fija): desde cualquier versión, la caja termina igual con y
//   sin compactar. El SQL que aplica la regla lo prueba
//   change-log-compaction.db.spec.ts contra la base real.
// - Las validaciones de `compactChangeLog` antes de tocar la base.
import type { TenantPrismaService } from '@mt-pos/backend-tenancy';
import type { SyncChange } from '@mt-pos/shared-contracts';
import { SyncPullService } from '../sync-pull.service';
import {
  ChangeLogCompactionError,
  compactChangeLog,
} from './change-log-compaction';

const BRANCH_A = '0193a3e0-0000-7000-8000-0000000000a1';
const BRANCH_B = '0193a3e0-0000-7000-8000-0000000000b2';
const TERMINAL = '0193a3e0-0000-7000-8000-0000000000c3';

interface LogRow {
  readonly version: bigint;
  readonly entity: string;
  readonly entityId: string;
  readonly branchId: string | null;
}

interface Format {
  branchId: string;
  prefix: string;
  pluLength: number;
  valueLength: number;
  valueKind: string;
  active: boolean;
  deletedAt: Date | null;
}

interface Method {
  code: string;
  name: string;
  type: string;
  allowsChange: boolean;
  active: boolean;
  deletedAt: Date | null;
}

/** Servidor falso: estado vigente y bitácora, como la escriben los triggers. */
class FakeServer {
  readonly formats = new Map<string, Format>();
  readonly methods = new Map<string, Method>();
  log: LogRow[] = [];
  private version = 0n;

  private write(entity: string, entityId: string, branchId: string | null) {
    this.log.push({ version: ++this.version, entity, entityId, branchId });
  }

  /** Como change_log_scale_label_format: si cambia de sucursal, anota ambas. */
  saveFormat(id: string, next: Format) {
    const prev = this.formats.get(id);
    if (prev && prev.branchId !== next.branchId) {
      this.write('ScaleLabelFormat', id, prev.branchId);
    }
    this.formats.set(id, next);
    this.write('ScaleLabelFormat', id, next.branchId);
  }

  saveMethod(id: string, next: Method) {
    this.methods.set(id, next);
    this.write('PaymentMethod', id, null);
  }

  /** El subconjunto de Prisma que usa SyncPullService. */
  prisma() {
    const byIds = <T>(map: Map<string, T>, ids: string[]) =>
      ids.flatMap((id) => {
        const row = map.get(id);
        return row ? [{ id, ...row }] : [];
      });
    return {
      terminal: {
        findUnique: async () => ({ branchId: BRANCH_A }),
        findMany: async () => [],
      },
      changeLog: {
        findMany: async (args: {
          where: { version: { gt: bigint } };
          take: number;
        }) =>
          this.log
            .filter(
              (r) =>
                r.version > args.where.version.gt &&
                (r.branchId === null || r.branchId === BRANCH_A),
            )
            .slice(0, args.take),
      },
      productVariant: { findMany: async () => [] },
      numberingRange: { findMany: async () => [] },
      taxRate: { findMany: async () => [] },
      paymentMethod: {
        findMany: async (args: { where: { id: { in: string[] } } }) =>
          byIds(this.methods, args.where.id.in),
      },
      scaleLabelFormat: {
        findMany: async (args: { where: { id: { in: string[] } } }) =>
          byIds(this.formats, args.where.id.in),
      },
    };
  }
}

/** La regla de la compactación: la versión mayor de cada grupo. */
function compactBy(
  log: readonly LogRow[],
  key: (r: LogRow) => string,
): LogRow[] {
  const keep = new Map<string, bigint>();
  for (const r of log) {
    const k = key(r);
    const v = keep.get(k);
    if (v === undefined || r.version > v) keep.set(k, r.version);
  }
  const kept = new Set(keep.values());
  return log.filter((r) => kept.has(r.version));
}

const byGroup = (r: LogRow) => `${r.entity}:${r.entityId}:${r.branchId}`;
const byEntityOnly = (r: LogRow) => `${r.entity}:${r.entityId}`;

/** Generador con semilla (mulberry32): historias repetibles. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomHistory(seed: number, steps: number): FakeServer {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(next() * items.length)] as T;
  const server = new FakeServer();
  const formatIds = ['f1', 'f2', 'f3'];
  const methodIds = ['m1', 'm2'];
  for (let i = 0; i < steps; i++) {
    if (next() < 0.6) {
      const id = pick(formatIds);
      server.saveFormat(id, {
        branchId: pick([BRANCH_A, BRANCH_B]),
        prefix: pick(['2', '20', '28']),
        pluLength: pick([4, 5]),
        valueLength: 5,
        valueKind: pick(['WEIGHT', 'PRICE']),
        active: next() < 0.8,
        deletedAt: next() < 0.1 ? new Date(0) : null,
      });
    } else {
      const id = pick(methodIds);
      server.saveMethod(id, {
        code: id,
        name: `Medio ${i}`,
        type: 'CASH',
        allowsChange: true,
        active: next() < 0.8,
        deletedAt: null,
      });
    }
  }
  return server;
}

/** La caja: pagina desde `since` y aplica en orden (el último gana). */
async function stateFrom(
  service: SyncPullService,
  since: bigint,
  limit: number,
): Promise<Record<string, unknown>> {
  const state: Record<string, unknown> = {};
  let cursor = since.toString();
  for (;;) {
    const page = await service.pull({
      terminalId: TERMINAL,
      sinceVersion: cursor,
      limit,
    });
    for (const c of page.changes as SyncChange[]) {
      state[`${c.entity}:${c.entityId}`] = c.data;
    }
    cursor = page.toVersion;
    if (!page.hasMore) return state;
  }
}

function serviceOver(server: FakeServer): SyncPullService {
  const prisma = server.prisma();
  return new SyncPullService({
    client: async () => prisma,
  } as unknown as TenantPrismaService);
}

/** Estados desde cada versión, con la bitácora completa y con `log`. */
async function compare(server: FakeServer, log: LogRow[], limit: number) {
  const service = serviceOver(server);
  const full = server.log;
  const sinces = [0n, ...full.map((r) => r.version)];
  const expected: Record<string, unknown>[] = [];
  for (const s of sinces) expected.push(await stateFrom(service, s, limit));
  server.log = log;
  const actual: Record<string, unknown>[] = [];
  for (const s of sinces) actual.push(await stateFrom(service, s, limit));
  server.log = full;
  return { expected, actual };
}

describe('compactar la bitácora (regla de agrupación)', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'historia %i: desde cualquier versión, la caja termina igual',
    async (seed) => {
      const server = randomHistory(seed, 40);
      const compacted = compactBy(server.log, byGroup);
      expect(compacted.length).toBeLessThan(server.log.length);
      for (const limit of [1, 3, 500]) {
        const { expected, actual } = await compare(server, compacted, limit);
        expect(actual).toEqual(expected);
      }
    },
  );

  it('agrupar solo por entidad pierde la salida de la sucursal', async () => {
    const server = new FakeServer();
    const format: Format = {
      branchId: BRANCH_A,
      prefix: '28',
      pluLength: 5,
      valueLength: 5,
      valueKind: 'PRICE',
      active: true,
      deletedAt: null,
    };
    server.saveFormat('f1', format);
    server.saveFormat('f1', { ...format, branchId: BRANCH_B });
    server.saveFormat('f1', { ...format, branchId: BRANCH_B, pluLength: 4 });

    const right = await compare(server, compactBy(server.log, byGroup), 500);
    expect(right.actual).toEqual(right.expected);
    expect(right.actual[1]?.['ScaleLabelFormat:f1']).toBeNull();

    const wrong = await compare(
      server,
      compactBy(server.log, byEntityOnly),
      500,
    );
    // La caja de A nunca se entera de que el formato salió.
    expect(wrong.actual[1]?.['ScaleLabelFormat:f1']).toBeUndefined();
  });
});

describe('compactChangeLog: validaciones', () => {
  /** Base falsa: responde a la consulta del índice y anota lo demás. */
  function fakeDb(indexFound: boolean) {
    const queries: string[] = [];
    const db = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        queries.push(sql);
        if (sql.includes('to_regclass')) return [{ found: indexFound }];
        throw new Error('no debería consultar más');
      },
    };
    return {
      db: db as unknown as Parameters<typeof compactChangeLog>[0],
      queries,
    };
  }

  it('sin el índice falla con INDEX_MISSING y no borra nada', async () => {
    const { db, queries } = fakeDb(false);
    const error = await compactChangeLog(db).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChangeLogCompactionError);
    expect((error as ChangeLogCompactionError).code).toBe('INDEX_MISSING');
    expect(queries).toHaveLength(1);
  });

  it('rechaza un horizonte o un lote inválidos sin consultar', async () => {
    const { db, queries } = fakeDb(true);
    await expect(compactChangeLog(db, { olderThanDays: -1 })).rejects.toThrow(
      RangeError,
    );
    await expect(compactChangeLog(db, { olderThanDays: 1.5 })).rejects.toThrow(
      RangeError,
    );
    await expect(compactChangeLog(db, { batchSize: 0 })).rejects.toThrow(
      RangeError,
    );
    expect(queries).toHaveLength(0);
  });
});
