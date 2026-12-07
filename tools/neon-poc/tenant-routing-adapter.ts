// PROTOTIPO de la prueba de Neon, no es código de producción.
//
// Un solo PrismaClient para todos los tenants: cada consulta va al pool `pg`
// del tenant que esté en el contexto asíncrono (en el backend sería nestjs-cls,
// regla 8). Mide si se evita el costo de ~5,4 MB de heap por PrismaClient del
// esquema del tenant. Si se adopta, viviría en libs/backend/tenancy (regla 7).
import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaPg } from '@prisma/adapter-pg';
import type {
  ConnectionInfo,
  IsolationLevel,
  SqlDriverAdapter,
  SqlDriverAdapterFactory,
  SqlQuery,
  SqlResultSet,
  Transaction,
} from '@prisma/driver-adapter-utils';

export const tenantContext = new AsyncLocalStorage<string>();

/** Resuelve la URL de un tenant; en producción, el plano de control. */
export type ResolveUrl = (tenantId: string) => Promise<string>;

/** Observador opcional de cada SQL enrutado (solo para verificar el aislamiento). */
export type OnRoute = (tenantId: string, sql: string) => void;

class TenantRoutingAdapter implements SqlDriverAdapter {
  readonly provider = 'postgres' as const;
  readonly adapterName = 'mt-pos-tenant-routing';
  private readonly adapters = new Map<string, Promise<SqlDriverAdapter>>();

  constructor(
    private readonly resolveUrl: ResolveUrl,
    private readonly poolMax: number,
    private readonly onRoute?: OnRoute,
  ) {}

  /** Adaptador `pg` del tenant en contexto. Sin tenant, falla: nunca hay base por defecto. */
  private current(sql = ''): Promise<SqlDriverAdapter> {
    const tenantId = tenantContext.getStore();
    if (!tenantId) throw new Error('Consulta sin tenant en el contexto');
    this.onRoute?.(tenantId, sql);
    let adapter = this.adapters.get(tenantId);
    if (!adapter) {
      adapter = this.resolveUrl(tenantId).then((connectionString) =>
        new PrismaPg({ connectionString, max: this.poolMax }).connect(),
      );
      adapter.catch(() => this.adapters.delete(tenantId));
      this.adapters.set(tenantId, adapter);
    }
    return adapter;
  }

  async queryRaw(params: SqlQuery): Promise<SqlResultSet> {
    return (await this.current(params.sql)).queryRaw(params);
  }
  async executeRaw(params: SqlQuery): Promise<number> {
    return (await this.current(params.sql)).executeRaw(params);
  }
  async executeScript(script: string): Promise<void> {
    return (await this.current()).executeScript(script);
  }
  /** La transacción queda atada a la conexión del tenant que la abrió. */
  async startTransaction(
    isolationLevel?: IsolationLevel,
  ): Promise<Transaction> {
    return (await this.current()).startTransaction(isolationLevel);
  }
  getConnectionInfo(): ConnectionInfo {
    // Lo mismo que devuelve PrismaPg sin opción `schema`.
    return { supportsRelationJoins: true };
  }
  /** Pools abiertos (para la medición). */
  get size(): number {
    return this.adapters.size;
  }
  async dispose(): Promise<void> {
    const all = await Promise.allSettled(this.adapters.values());
    await Promise.all(
      all.map((a) =>
        a.status === 'fulfilled' ? a.value.dispose() : undefined,
      ),
    );
    this.adapters.clear();
  }
}

export class TenantRoutingAdapterFactory implements SqlDriverAdapterFactory {
  readonly provider = 'postgres' as const;
  readonly adapterName = 'mt-pos-tenant-routing';
  readonly adapter: TenantRoutingAdapter;

  constructor(resolveUrl: ResolveUrl, poolMax = 2, onRoute?: OnRoute) {
    this.adapter = new TenantRoutingAdapter(resolveUrl, poolMax, onRoute);
  }
  async connect(): Promise<SqlDriverAdapter> {
    return this.adapter;
  }
}
