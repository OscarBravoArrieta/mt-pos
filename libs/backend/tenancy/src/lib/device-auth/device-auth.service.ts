/**
 * Autenticación de la caja como dispositivo (docs/arquitectura.md §5). Solo
 * la usa el camino del sync: la venta nunca pide token (regla 1).
 *
 * 1. `issuePairingCode` (función aparte): el comando `pair-device` emite un código de un solo
 *    uso, 10 minutos, para una terminal existente del tenant.
 * 2. `pair`: la caja canjea el código y recibe `deviceId` y un secreto de 32
 *    bytes; el plano de control guarda solo su SHA-256.
 * 3. `issueToken`: con red, la caja cambia el secreto por un JWT de 15 minutos.
 * 4. `verifyAccessToken`: valida un token de caja (el guard global usa
 *    `AccessTokenSigner.verifyAny`, que acepta también tokens de usuario).
 *
 * Un dispositivo revocado o un tenant CANCELLED (o PROVISIONING) no reciben
 * token: dejan de sincronizar a más tardar cuando vence el que tienen.
 */
import {
  DEVICE_PLATFORMS,
  type DeviceAuthErrorCode,
  type DevicePairingRequest,
  type DevicePairingResponse,
  type DevicePlatform,
  type DeviceTokenRequest,
  type DeviceTokenResponse,
} from '@mt-pos/shared-contracts';
import type { TenantStatus } from '../../generated/control-plane/client';
import {
  generateDeviceSecret,
  generatePairingCode,
  hashSecret,
  normalizePairingCode,
  PAIRING_CODE_TTL_MS,
  secretMatches,
} from './device-secrets';
import {
  type DeviceRegistry,
  isUuid,
  type RedemptionResult,
  type RevocationResult,
} from './device-registry';
import type { TerminalProgress } from './terminal-progress';
import {
  type DeviceTokenClaims,
  type AccessTokenSigner,
  InvalidAccessTokenError,
} from '../access-token';

/** Tenants cuyas cajas reciben token. El bloqueo de SUSPENDED lo hace el sync. */
const TOKEN_STATUSES: readonly TenantStatus[] = ['ACTIVE', 'SUSPENDED'];
const MAX_APP_VERSION_LENGTH = 64;

/**
 * Error hacia la caja. `code` es lo único que le llega; `reason` queda en los
 * logs del servidor (sin secretos ni tokens).
 */
export class DeviceAuthError extends Error {
  override readonly name = 'DeviceAuthError';
  constructor(
    readonly code: DeviceAuthErrorCode,
    readonly reason: string,
  ) {
    super(reason);
  }
}

export type PairingErrorCode =
  | 'INVALID_INPUT'
  | 'TENANT_NOT_FOUND'
  | 'TENANT_NOT_ACTIVE'
  | 'OPERATOR_NOT_ALLOWED'
  | 'TERMINAL_NOT_FOUND'
  | 'DEVICE_ALREADY_PAIRED'
  | 'DEVICE_NOT_FOUND';

/**
 * Error de los comandos `pair-device` y `revoke-device` (para el operador, no
 * para la caja).
 */
export class PairingError extends Error {
  override readonly name = 'PairingError';
  constructor(
    readonly code: PairingErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface TerminalRecord {
  readonly id: string;
  readonly name: string;
}

export interface IssuePairingCodeInput {
  /** Id o slug del tenant. */
  readonly tenant: string;
  readonly terminalId: string;
  /** Correo del `PlatformUser` que empareja (soporte o dueño del comercio). */
  readonly operatorEmail: string;
  /** Reemplaza la credencial de una caja ya emparejada (reinstalación). */
  readonly replace: boolean;
  /**
   * Busca la terminal activa en la base del tenant. Lo pone quien llama: este
   * servicio solo conoce el plano de control.
   */
  readonly findTerminal: (
    tenantId: string,
    terminalId: string,
  ) => Promise<TerminalRecord | null>;
}

export interface IssuedPairingCode {
  readonly code: string;
  readonly expiresAt: Date;
  readonly tenantId: string;
  readonly terminalName: string;
}

/**
 * Paso 1, desde el comando `pair-device`: código de un solo uso para una
 * terminal activa del tenant. No necesita las llaves del token.
 */
export async function issuePairingCode(
  registry: DeviceRegistry,
  input: IssuePairingCodeInput,
  clock: () => Date = () => new Date(),
): Promise<IssuedPairingCode> {
  if (!isUuid(input.terminalId)) {
    throw new PairingError('INVALID_INPUT', 'La terminal debe ser un UUID');
  }
  const tenant = await registry.findTenant(input.tenant);
  if (!tenant) {
    throw new PairingError(
      'TENANT_NOT_FOUND',
      `No existe el tenant ${input.tenant}`,
    );
  }
  if (tenant.status !== 'ACTIVE') {
    throw new PairingError(
      'TENANT_NOT_ACTIVE',
      `El tenant ${tenant.slug} está en estado ${tenant.status}`,
    );
  }
  const operatorId = await registry.findOperator(
    input.operatorEmail,
    tenant.id,
  );
  if (!operatorId) {
    throw new PairingError(
      'OPERATOR_NOT_ALLOWED',
      'El operador no existe o no es soporte ni dueño del comercio',
    );
  }
  const device = await registry.findDevice(input.terminalId);
  if (device && device.tenantId !== tenant.id) {
    // Un Terminal.id es único entre todos los tenants: no debería pasar.
    throw new PairingError(
      'DEVICE_ALREADY_PAIRED',
      'Ese id ya está registrado en otro tenant',
    );
  }
  if (device && device.revokedAt === null && !input.replace) {
    throw new PairingError(
      'DEVICE_ALREADY_PAIRED',
      'La terminal ya tiene una caja emparejada; use --replace para reinstalarla',
    );
  }
  const terminal = await input.findTerminal(tenant.id, input.terminalId);
  if (!terminal) {
    throw new PairingError(
      'TERMINAL_NOT_FOUND',
      `No hay una terminal activa ${input.terminalId} en ${tenant.slug}`,
    );
  }
  const code = generatePairingCode();
  const now = clock();
  const expiresAt = new Date(now.getTime() + PAIRING_CODE_TTL_MS);
  await registry.createPairingCode(
    {
      tenantId: tenant.id,
      terminalId: terminal.id,
      terminalName: terminal.name,
      codeHash: hashSecret(normalizePairingCode(code) as string),
      replace: input.replace,
      createdBy: operatorId,
      expiresAt,
    },
    now,
  );
  return { code, expiresAt, tenantId: tenant.id, terminalName: terminal.name };
}

export interface RevokeDeviceInput {
  /** Id o slug del tenant. */
  readonly tenant: string;
  readonly terminalId: string;
  /** Correo del `PlatformUser` que revoca (soporte o dueño del comercio). */
  readonly operatorEmail: string;
  readonly reason?: string;
}

export interface RevokedDevice {
  readonly result: RevocationResult;
  readonly tenantId: string;
}

const MAX_REASON_LENGTH = 500;

/**
 * Comando `revoke-device`: la caja deja de recibir token y el sync la rechaza
 * en menos de `DEVICE_ACCESS_TTL_MS`, sin esperar a que venza el token que
 * tiene. Lo que vendió sin red sigue en su outbox: si se rehabilita (emparejar
 * de nuevo con su base local), lo envía. Funciona en cualquier estado del
 * tenant: una caja robada se revoca aunque el comercio esté suspendido.
 */
export async function revokeDevice(
  registry: DeviceRegistry,
  input: RevokeDeviceInput,
  clock: () => Date = () => new Date(),
): Promise<RevokedDevice> {
  if (!isUuid(input.terminalId)) {
    throw new PairingError('INVALID_INPUT', 'La terminal debe ser un UUID');
  }
  const reason = input.reason?.trim() || null;
  if (reason !== null && reason.length > MAX_REASON_LENGTH) {
    throw new PairingError(
      'INVALID_INPUT',
      `El motivo admite hasta ${MAX_REASON_LENGTH} caracteres`,
    );
  }
  const tenant = await registry.findTenant(input.tenant);
  if (!tenant) {
    throw new PairingError(
      'TENANT_NOT_FOUND',
      `No existe el tenant ${input.tenant}`,
    );
  }
  const operatorId = await registry.findOperator(
    input.operatorEmail,
    tenant.id,
  );
  if (!operatorId) {
    throw new PairingError(
      'OPERATOR_NOT_ALLOWED',
      'El operador no existe o no es soporte ni dueño del comercio',
    );
  }
  const device = await registry.findDevice(input.terminalId);
  // Una caja de otro tenant se reporta igual que una inexistente.
  if (!device || device.tenantId !== tenant.id) {
    throw new PairingError(
      'DEVICE_NOT_FOUND',
      `La terminal ${input.terminalId} no tiene una caja emparejada en ${tenant.slug}`,
    );
  }
  const result = await registry.revokeDevice({
    deviceId: device.id,
    revokedBy: operatorId,
    reason,
    now: clock(),
  });
  return { result, tenantId: tenant.id };
}

/** Qué debe hacer soporte con cada canje rechazado (va al log del servidor). */
const REDEMPTION_HINTS: Readonly<
  Record<Exclude<RedemptionResult['outcome'], 'PAIRED'>, string>
> = {
  INVALID_CODE: 'Código inexistente, vencido o ya usado: emita otro.',
  TENANT_NOT_ACTIVE: 'El comercio no está activo: reactívelo antes de emparejar.',
  ALREADY_PAIRED:
    'La terminal ya tiene una caja activa: use --replace o revóquela antes.',
  TERMINAL_MISMATCH:
    'La caja tiene la base local de otra terminal: emita el código para esa terminal.',
  REPLACE_WITHOUT_LOCAL_DATA:
    'La terminal ya tuvo una caja y esta no trae su base local: otro código no sirve; enrólela como terminal nueva.',
};

export class DeviceAuthService {
  constructor(
    private readonly registry: DeviceRegistry,
    private readonly signer: AccessTokenSigner,
    private readonly progress: TerminalProgress,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async pair(request: DevicePairingRequest): Promise<DevicePairingResponse> {
    const code = normalizePairingCode(request.code);
    if (!code) {
      throw new DeviceAuthError('PAIRING_CODE_INVALID', 'Código mal formado');
    }
    if (!DEVICE_PLATFORMS.includes(request.platform as DevicePlatform)) {
      throw new DeviceAuthError(
        'PAIRING_CODE_INVALID',
        'Plataforma desconocida',
      );
    }
    const now = this.clock();
    const codeHash = hashSecret(code);
    await this.assertLocalDataCurrent(request, codeHash, now);
    const deviceSecret = generateDeviceSecret();
    const result = await this.registry.redeemPairingCode({
      codeHash,
      credentialHash: hashSecret(deviceSecret),
      platform: request.platform,
      appVersion: appVersion(request.appVersion),
      // GraphQL entrega `null` si la caja no lo mandó.
      expectedTerminalId: request.terminalId ?? undefined,
      now,
    });
    if (result.outcome !== 'PAIRED') {
      // A la caja le llega solo PAIRING_CODE_INVALID (las versiones
      // anteriores no conocen otro código, regla 12); el motivo y qué hacer
      // quedan en el log para soporte (revisión del PR #28).
      throw new DeviceAuthError(
        'PAIRING_CODE_INVALID',
        `Canje: ${result.outcome}. ${REDEMPTION_HINTS[result.outcome]}`,
      );
    }
    return {
      deviceId: result.deviceId,
      tenantId: result.tenantId,
      deviceSecret,
    };
  }

  /**
   * Una caja que vuelve con su base (`terminalId`) no puede ir atrás de lo
   * que el servidor ya recibió de esa terminal: sería una copia vieja o un
   * disco clonado, y reusaría `local_seq` y consecutivos DIAN ya gastados
   * (regla 6). Se rechaza sin gastar el código; esa caja se enrola como
   * terminal nueva.
   *
   * Comparar `local_seq` basta: cada venta toma su consecutivo y escribe su
   * evento en la misma transacción (regla 4). No detecta lo que la caja
   * original nunca envió, ni un cliente modificado que declare otro número:
   * protege contra errores de operación.
   *
   * Sin `lastLocalSeq` (caja de una versión anterior) no se verifica (regla
   * 12); el resolver lo deja en el log.
   */
  private async assertLocalDataCurrent(
    request: DevicePairingRequest,
    codeHash: string,
    now: Date,
  ): Promise<void> {
    const terminalId = request.terminalId ?? undefined;
    const lastLocalSeq = request.lastLocalSeq ?? undefined;
    if (terminalId === undefined || lastLocalSeq === undefined) return;
    if (!Number.isSafeInteger(lastLocalSeq) || lastLocalSeq < 0) {
      throw new DeviceAuthError(
        'PAIRING_CODE_INVALID',
        'lastLocalSeq mal formado',
      );
    }
    const pending = await this.registry.findPairingCode(codeHash, now);
    // Código inválido o de otra terminal: lo resuelve el canje.
    if (!pending || pending.terminalId !== terminalId) return;
    const confirmed = await this.progress.lastConfirmedSeq(
      pending.tenantId,
      terminalId,
    );
    if (confirmed !== null && BigInt(lastLocalSeq) < confirmed) {
      throw new DeviceAuthError(
        'LOCAL_DATA_STALE',
        `Base local desactualizada (${terminalId}): local_seq ${lastLocalSeq}, el servidor ya recibió ${confirmed}`,
      );
    }
  }

  async issueToken(request: DeviceTokenRequest): Promise<DeviceTokenResponse> {
    const device = await this.registry.findDevice(request.deviceId);
    // Mismo error para todo: no revela si el dispositivo existe.
    if (!device || typeof request.deviceSecret !== 'string') {
      throw new DeviceAuthError(
        'DEVICE_AUTH_FAILED',
        'Dispositivo desconocido',
      );
    }
    if (!secretMatches(request.deviceSecret, device.credentialHash)) {
      throw new DeviceAuthError(
        'DEVICE_AUTH_FAILED',
        `Secreto errado (${device.id})`,
      );
    }
    if (device.revokedAt !== null) {
      throw new DeviceAuthError(
        'DEVICE_AUTH_FAILED',
        `Revocado (${device.id})`,
      );
    }
    if (!TOKEN_STATUSES.includes(device.tenantStatus)) {
      throw new DeviceAuthError(
        'DEVICE_AUTH_FAILED',
        `Tenant ${device.tenantId} en ${device.tenantStatus} (${device.id})`,
      );
    }
    const now = this.clock();
    const signed = await this.signer.sign(
      { tenantId: device.tenantId, deviceId: device.id },
      now,
    );
    await this.registry.recordSeen(
      device.id,
      now,
      appVersion(request.appVersion),
    );
    return {
      accessToken: signed.token,
      expiresAt: signed.expiresAt.toISOString(),
    };
  }

  async verifyAccessToken(token: string): Promise<DeviceTokenClaims> {
    try {
      return await this.signer.verify(token, this.clock());
    } catch (error) {
      if (error instanceof InvalidAccessTokenError) {
        throw new DeviceAuthError('UNAUTHENTICATED', error.message);
      }
      throw error;
    }
  }
}

function appVersion(value: unknown): string {
  return typeof value === 'string'
    ? value.slice(0, MAX_APP_VERSION_LENGTH)
    : '';
}
