import type { ClsService } from 'nestjs-cls';
import { TenantConnectionResolver } from './tenant-connection';
import { TenantPrismaService } from './tenant-prisma.service';

// URL de ejemplo, no real. Crear un PrismaClient no abre conexión.
const SAMPLE = 'postgresql://user:secret@localhost:5432/neondb';

class FakeResolver extends TenantConnectionResolver {
  readonly calls: string[] = [];
  async resolveDatabaseUrl(tenantId: string): Promise<string> {
    this.calls.push(tenantId);
    return `${SAMPLE}?application_name=${tenantId}`;
  }
}

const noContext = {} as ClsService;

describe('TenantPrismaService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('crea un cliente por tenant y lo reutiliza', async () => {
    const resolver = new FakeResolver();
    const service = new TenantPrismaService(noContext, resolver);
    const a1 = await service.clientFor('a');
    const a2 = await service.clientFor('a');
    const b = await service.clientFor('b');
    expect(a1).toBe(a2);
    expect(b).not.toBe(a1);
    expect(resolver.calls).toEqual(['a', 'b']);
    await service.onModuleDestroy();
  });

  it('respeta el tope y cierra con $disconnect al vencer el margen', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const service = new TenantPrismaService(noContext, new FakeResolver(), {
      maxClients: 1,
      evictionGraceMs: 100,
    });
    const a = await service.clientFor('a');
    const disconnect = vi.spyOn(a, '$disconnect');
    await service.clientFor('b');
    expect(service.stats()).toEqual({ active: 1, retiring: 1 });
    expect(disconnect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(service.stats()).toEqual({ active: 1, retiring: 0 });
    await service.onModuleDestroy();
  });

  it('usa el tenant del contexto de la petición', async () => {
    const resolver = new FakeResolver();
    const cls = { get: () => 'tienda-1' } as unknown as ClsService;
    const service = new TenantPrismaService(cls, resolver);
    await service.client();
    expect(resolver.calls).toEqual(['tienda-1']);
    await service.onModuleDestroy();
  });

  it('falla si no hay tenant en el contexto', () => {
    const cls = { get: () => undefined } as unknown as ClsService;
    const service = new TenantPrismaService(cls, new FakeResolver());
    expect(() => service.client()).toThrow('No hay tenant');
  });
});
