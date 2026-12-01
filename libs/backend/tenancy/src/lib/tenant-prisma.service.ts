import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { ClsService } from 'nestjs-cls';
import { PrismaClient } from '../generated/tenant/client';
import { TENANT_ID_KEY, TenantConnectionResolver } from './tenant-connection';

export type TenantPrismaClient = PrismaClient;

/**
 * Entrega el `PrismaClient` de la base del tenant de la petición en curso.
 * El tenant viaja en el contexto de nestjs-cls (regla 8), no en providers
 * `Scope.REQUEST`. Hay un cliente por tenant, creado al primer uso y
 * reutilizado; ningún módulo de negocio crea un `PrismaClient` propio (regla 7).
 */
@Injectable()
export class TenantPrismaService implements OnModuleDestroy {
  private readonly clients = new Map<string, Promise<PrismaClient>>();

  constructor(
    private readonly cls: ClsService,
    private readonly resolver: TenantConnectionResolver,
  ) {}

  /** Cliente del tenant de la petición en curso. */
  client(): Promise<TenantPrismaClient> {
    const tenantId = this.cls.get<string>(TENANT_ID_KEY);
    if (!tenantId) {
      throw new Error('No hay tenant en el contexto de la petición');
    }
    return this.clientFor(tenantId);
  }

  /** Cliente de un tenant explícito (trabajos fuera de una petición, pruebas). */
  clientFor(tenantId: string): Promise<TenantPrismaClient> {
    let client = this.clients.get(tenantId);
    if (!client) {
      client = this.resolver
        .resolveDatabaseUrl(tenantId)
        .then(
          (connectionString) =>
            new PrismaClient({ adapter: new PrismaPg({ connectionString }) }),
        );
      // Si la resolución falla, no se deja la promesa rechazada en caché.
      client.catch(() => this.clients.delete(tenantId));
      this.clients.set(tenantId, client);
    }
    return client;
  }

  async onModuleDestroy(): Promise<void> {
    const clients = await Promise.allSettled(this.clients.values());
    await Promise.all(
      clients.map((c) =>
        c.status === 'fulfilled' ? c.value.$disconnect() : undefined,
      ),
    );
    this.clients.clear();
  }
}
