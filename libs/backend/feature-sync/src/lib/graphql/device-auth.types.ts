import { Field, Float, InputType, ObjectType } from '@nestjs/graphql';
import type {
  DevicePairingRequest,
  DevicePairingResponse,
  DevicePlatform,
  DeviceTokenRequest,
  DeviceTokenResponse,
} from '@mt-pos/shared-contracts';

// Tipos GraphQL del contrato de libs/shared/contracts/src/lib/device-auth.ts.

@InputType('DevicePairingInput')
export class DevicePairingInput implements DevicePairingRequest {
  @Field() code!: string;
  /** Se valida en `DeviceAuthService` contra `DEVICE_PLATFORMS`. */
  @Field(() => String) platform!: DevicePlatform;
  @Field() appVersion!: string;
  @Field({ nullable: true }) terminalId?: string;
  /**
   * `Float` y no `Int` (32 bits): admite los mismos enteros seguros que valida
   * el servicio; `ProcessedEvent.localSeq` es BigInt.
   */
  @Field(() => Float, { nullable: true }) lastLocalSeq?: number;
}

@ObjectType('DevicePairingResult')
export class DevicePairingResultObject implements DevicePairingResponse {
  @Field() deviceId!: string;
  @Field() tenantId!: string;
  @Field() deviceSecret!: string;
}

@InputType('DeviceTokenInput')
export class DeviceTokenInput implements DeviceTokenRequest {
  @Field() deviceId!: string;
  @Field() deviceSecret!: string;
  @Field() appVersion!: string;
}

@ObjectType('DeviceTokenResult')
export class DeviceTokenResultObject implements DeviceTokenResponse {
  @Field() accessToken!: string;
  @Field() expiresAt!: string;
}
