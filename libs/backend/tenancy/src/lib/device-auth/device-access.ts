/**
 * ¿Puede esta caja sincronizar ahora? (docs/arquitectura.md §5).
 *
 * El token de la caja dura 15 minutos. Sin esta verificación, una caja
 * revocada seguiría enviando y recibiendo datos hasta que venza. `syncPush` y
 * `syncPull` la consultan en cada llamada; `OK` y `TENANT_SUSPENDED` se
 * guardan `DEVICE_ACCESS_TTL_MS` por caja, para no ir al plano de control en
 * cada ciclo (cada caja sincroniza cada 15 s).
 *
 * `REVOKED` no se guarda (revisión del PR #28): una caja re-emparejada justo
 * después de revocarla recibiría `UNAUTHENTICATED` con su token nuevo y
 * esperaría 5 minutos. Consultar cada vez no cuesta: una caja revocada deja
 * de llamar en cuanto el servidor le niega el secreto.
 *
 * - `OK`: sigue.
 * - `REVOKED`: revocada, sin registro, de otro tenant que el del token o de
 *   un tenant sin acceso (CANCELLED, PROVISIONING). Se le responde
 *   como a un token inválido: la caja pide otro, el servidor le rechaza el
 *   secreto y la caja pide emparejarse de nuevo, sin perder su outbox.
 * - `TENANT_SUSPENDED`: el comercio está suspendido. La caja sigue vendiendo
 *   sin red; sus eventos esperan en el outbox hasta que se reactive.
 *
 * Nunca está en el camino de la venta (regla 1).
 */
import type { DeviceRegistry } from './device-registry';

export type DeviceAccess = 'OK' | 'REVOKED' | 'TENANT_SUSPENDED';

/** Lo más que tarda en verse una revocación, una suspensión o una reactivación. */
export const DEVICE_ACCESS_TTL_MS = 30_000;
/** Tope de entradas del caché; al pasarlo se descartan las vencidas o todas. */
const MAX_ENTRIES = 10_000;

export class DeviceAccessGate {
  private readonly cache = new Map<
    string,
    { readonly access: DeviceAccess; readonly expiresAtMs: number }
  >();

  constructor(
    private readonly registry: DeviceRegistry,
    private readonly clock: () => Date = () => new Date(),
    private readonly ttlMs: number = DEVICE_ACCESS_TTL_MS,
  ) {}

  /** `tenantId` y `deviceId` salen del token de la caja. */
  async check(tenantId: string, deviceId: string): Promise<DeviceAccess> {
    const key = `${tenantId}:${deviceId}`;
    const nowMs = this.clock().getTime();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAtMs > nowMs) return cached.access;

    const access = await this.lookup(tenantId, deviceId);
    if (access === 'REVOKED') {
      this.cache.delete(key);
      return access;
    }
    if (this.cache.size >= MAX_ENTRIES) this.prune(nowMs);
    this.cache.set(key, { access, expiresAtMs: nowMs + this.ttlMs });
    return access;
  }

  private async lookup(
    tenantId: string,
    deviceId: string,
  ): Promise<DeviceAccess> {
    const device = await this.registry.findDevice(deviceId);
    if (!device || device.tenantId !== tenantId || device.revokedAt !== null) {
      return 'REVOKED';
    }
    switch (device.tenantStatus) {
      case 'ACTIVE':
        return 'OK';
      case 'SUSPENDED':
        return 'TENANT_SUSPENDED';
      default:
        return 'REVOKED';
    }
  }

  private prune(nowMs: number): void {
    for (const [key, entry] of this.cache) {
      if (entry.expiresAtMs <= nowMs) this.cache.delete(key);
    }
    if (this.cache.size >= MAX_ENTRIES) this.cache.clear();
  }
}
