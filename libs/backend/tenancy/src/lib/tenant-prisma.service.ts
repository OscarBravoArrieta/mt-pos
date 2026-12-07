import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { ClsService } from 'nestjs-cls';
import { PrismaClient } from '../generated/tenant/client';
import {
  ClientCache,
  type ClientCacheOptions,
  DEFAULT_CLIENT_CACHE_OPTIONS,
} from './client-cache';
import { TENANT_ID_KEY, TenantConnectionResolver } from './tenant-connection';

export type TenantPrismaClient = PrismaClient;

/** Token de las opciones del caché de clientes (tope y margen de gracia). */
export const TENANT_CLIENT_CACHE_OPTIONS = Symbol(
  'TENANT_CLIENT_CACHE_OPTIONS',
);

/**
 * Entrega el `PrismaClient` de la base del tenant de la petición en curso.
 * El tenant viaja en el contexto de nestjs-cls (regla 8), no en providers
 * `Scope.REQUEST`. Hay un cliente por tenant, creado al primer uso y
 * reutilizado; ningún módulo de negocio crea un `PrismaClient` propio (regla 7).
 *
 * Los clientes viven en un caché LRU con tope (`ClientCache`). El cliente
 * devuelto sirve para la petición en curso: no se guarda en un campo ni se
 * reutiliza entre peticiones, porque al desalojarse se cierra pasado el
 * margen de gracia.
 */
@Injectable()
export class TenantPrismaService implements OnModuleDestroy {
  private readonly logger = new Logger(TenantPrismaService.name);
  private readonly cache: ClientCache<PrismaClient>;

  constructor(
    private readonly cls: ClsService,
    private readonly resolver: TenantConnectionResolver,
    @Optional()
    @Inject(TENANT_CLIENT_CACHE_OPTIONS)
    options: ClientCacheOptions = DEFAULT_CLIENT_CACHE_OPTIONS,
  ) {
    this.cache = new ClientCache<PrismaClient>(options, {
      create: async (tenantId) => {
        const connectionString =
          await this.resolver.resolveDatabaseUrl(tenantId);
        return new PrismaClient({
          adapter: new PrismaPg({ connectionString }),
        });
      },
      dispose: (client) => client.$disconnect(),
      // Solo el tenant y el tipo de error: el mensaje podría traer la URL (regla 13).
      onDisposeError: (tenantId, error) =>
        this.logger.warn(
          `No se pudo cerrar el cliente del tenant ${tenantId}: ${errorKind(error)}`,
        ),
    });
  }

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
    return this.cache.get(tenantId);
  }

  /** Clientes abiertos y clientes que esperan su cierre. */
  stats(): { readonly active: number; readonly retiring: number } {
    return this.cache.stats();
  }

  onModuleDestroy(): Promise<void> {
    return this.cache.close();
  }
}

function errorKind(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? `${error.name} ${code}` : error.name;
  }
  return 'desconocido';
}
