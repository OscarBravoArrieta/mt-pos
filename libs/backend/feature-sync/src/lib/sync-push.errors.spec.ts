import { Prisma } from '@mt-pos/backend-tenancy';
import { isWriteConflict, rawSqlState } from './sync-push.service';

/** Error de SQL directo como lo entrega Prisma 7 con adapter-pg. */
const rawSqlError = (originalCode: string) =>
  new Prisma.PrismaClientKnownRequestError('Raw query failed', {
    code: 'P2010',
    clientVersion: 'test',
    meta: {
      driverAdapterError: {
        cause: { originalCode, kind: 'TransactionWriteConflict' },
      },
    },
  });

const known = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('x', {
    code,
    clientVersion: 'test',
  });

describe('clasificación de errores de Postgres en syncPush', () => {
  it('lee el SQLSTATE de un error de SQL directo', () => {
    expect(rawSqlState(rawSqlError('22003'))).toBe('22003');
    expect(rawSqlState(known('P2002'))).toBeNull();
    expect(rawSqlState(new Error('x'))).toBeNull();
    expect(
      rawSqlState(
        new Prisma.PrismaClientKnownRequestError('x', {
          code: 'P2010',
          clientVersion: 'test',
        }),
      ),
    ).toBeNull();
  });

  it('interbloqueo y fallo de serialización se reintentan, vengan de Prisma o de SQL directo', () => {
    expect(isWriteConflict(known('P2034'))).toBe(true);
    expect(isWriteConflict(rawSqlError('40P01'))).toBe(true);
    expect(isWriteConflict(rawSqlError('40001'))).toBe(true);
    expect(isWriteConflict(rawSqlError('22003'))).toBe(false);
    expect(isWriteConflict(known('P2028'))).toBe(false);
  });
});
