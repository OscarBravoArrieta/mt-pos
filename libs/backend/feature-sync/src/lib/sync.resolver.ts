import {
  ForbiddenException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
  DEVICE_ID_KEY,
  DeviceAccessGate,
  Public,
  TENANT_ID_KEY,
  TerminalProgress,
} from '@mt-pos/backend-tenancy';
import {
  SYNC_CAPABILITIES,
  type SyncPullResponse,
  type SyncPushResponse,
} from '@mt-pos/shared-contracts';
import { GraphQLError } from 'graphql';
import { ClsService } from 'nestjs-cls';
import {
  SyncPushInput,
  SyncPushResultObject,
  SyncServerInfo,
} from './graphql/sync-push.types';
import { SyncPullInput, SyncPullResultObject } from './graphql/sync-pull.types';
import { SyncPullService } from './sync-pull.service';
import { SERVER_PROTOCOL_MIN, SyncPushService } from './sync-push.service';

@Resolver()
export class SyncResolver {
  private readonly logger = new Logger(SyncResolver.name);

  constructor(
    private readonly sync: SyncPushService,
    private readonly cls: ClsService,
    private readonly pullService: SyncPullService,
    private readonly access: DeviceAccessGate,
    private readonly progress: TerminalProgress,
  ) {}

  /**
   * Hora del servidor, protocolo mínimo y capacidades: la caja compara su
   * reloj antes de vender y solo pide los campos que el servidor anuncia.
   * Pública: no toca datos de ningún tenant.
   */
  @Public()
  @Query(() => SyncServerInfo)
  syncServerInfo(): SyncServerInfo {
    return {
      serverTime: new Date().toISOString(),
      serverProtocolMin: SERVER_PROTOCOL_MIN,
      capabilities: [...SYNC_CAPABILITIES],
    };
  }

  /**
   * Recibe un lote del outbox de una caja (docs/arquitectura.md §2). Exige el
   * token de la caja, y la caja solo envía lo de su propia terminal.
   */
  @Mutation(() => SyncPushResultObject)
  async syncPush(
    @Args('input', { type: () => SyncPushInput }) input: SyncPushInput,
  ): Promise<SyncPushResponse> {
    if (input.terminalId !== this.cls.get<string>(DEVICE_ID_KEY)) {
      throw new ForbiddenException(
        'El lote es de otra terminal que la del token',
      );
    }
    await this.assertCanSync();
    const response = await this.sync.push(input);
    // Después de procesar el lote: incluye lo que acaba de llegar.
    return {
      ...response,
      lastReceivedSeq: await this.lastReceivedSeq(),
      staleClearedAt: this.staleClearedAt(),
    };
  }

  /**
   * Cambios de datos maestros para la caja desde su última versión
   * (docs/arquitectura.md §2). Exige el token, y solo de su propia terminal.
   */
  @Query(() => SyncPullResultObject)
  async syncPull(
    @Args('input', { type: () => SyncPullInput }) input: SyncPullInput,
  ): Promise<SyncPullResponse> {
    if (input.terminalId !== this.cls.get<string>(DEVICE_ID_KEY)) {
      throw new ForbiddenException(
        'La consulta es de otra terminal que la del token',
      );
    }
    await this.assertCanSync();
    const response = await this.pullService.pull(input);
    return {
      ...response,
      lastReceivedSeq: await this.lastReceivedSeq(),
      staleClearedAt: this.staleClearedAt(),
    };
  }

  /**
   * Último desbloqueo de base vieja por soporte, de la lectura que hizo
   * `assertCanSync` (docs/specs/protocolo-sync.md, «Base restaurada»).
   */
  private staleClearedAt(): string | null {
    return (
      this.access
        .staleClearance(
          this.cls.get<string>(TENANT_ID_KEY),
          this.cls.get<string>(DEVICE_ID_KEY),
        )
        ?.toISOString() ?? null
    );
  }

  /**
   * Mayor `localSeq` recibido de la terminal del token. Si la caja va atrás,
   * su base es una copia vieja (restaurada o clonada) y deja de vender.
   */
  private async lastReceivedSeq(): Promise<string | null> {
    try {
      const seq = await this.progress.lastConfirmedSeq(
        this.cls.get<string>(TENANT_ID_KEY),
        this.cls.get<string>(DEVICE_ID_KEY),
      );
      return seq === null ? null : seq.toString();
    } catch (error) {
      // El lote ya se aplicó: no se tumba la respuesta. Con `null` la caja no
      // marca nada y lo revisa en la siguiente.
      this.logger.warn(
        `No se pudo calcular lastReceivedSeq: ${error instanceof Error ? error.name : 'error'}`,
      );
      return null;
    }
  }

  /**
   * Caja revocada o comercio suspendido, sin esperar a que venza el token
   * (docs/arquitectura.md §5).
   * - Revocada: `UNAUTHENTICATED`, como un token vencido. La caja pide otro, se
   *   lo niegan (`DEVICE_AUTH_FAILED`) y pide emparejarse de nuevo.
   * - Suspendido: `TENANT_SUSPENDED`. La caja conserva su credencial, muestra
   *   el aviso y reintenta; sus eventos esperan en el outbox.
   * En ambos casos el servidor no recibe ni entrega nada.
   */
  private async assertCanSync(): Promise<void> {
    const deviceId = this.cls.get<string>(DEVICE_ID_KEY);
    const tenantId = this.cls.get<string>(TENANT_ID_KEY);
    const access = await this.access.check(tenantId, deviceId);
    if (access === 'OK') return;
    this.logger.warn(`Sync rechazado: ${access} (${deviceId})`);
    if (access === 'TENANT_SUSPENDED') {
      throw new GraphQLError('El comercio está suspendido', {
        extensions: { code: 'TENANT_SUSPENDED' },
      });
    }
    throw new UnauthorizedException('Token de acceso inválido o vencido');
  }
}
