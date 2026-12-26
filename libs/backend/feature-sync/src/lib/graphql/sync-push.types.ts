import {
  Field,
  InputType,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import type {
  JsonValue,
  SyncErrorCode,
  SyncEvent,
  SyncEventResult,
  SyncEventStatus,
  SyncPushRequest,
  SyncPushResponse,
} from '@mt-pos/shared-contracts';
import { JSONScalar } from './json.scalar';

// Tipos GraphQL del contrato de libs/shared/contracts/src/lib/sync-push.ts.
// Cada clase implementa el tipo del contrato: si el contrato cambia, no compila.

export enum SyncEventStatusGql {
  APPLIED = 'APPLIED',
  REJECTED = 'REJECTED',
  FAILED = 'FAILED',
  CONFLICT = 'CONFLICT',
}
registerEnumType(SyncEventStatusGql, { name: 'SyncEventStatus' });

// Un registro por código de SyncErrorCode: si el contrato agrega uno y aquí
// falta, `satisfies` no compila.
const SYNC_ERROR_CODES = {
  TERMINAL_MISMATCH: 'TERMINAL_MISMATCH',
  EVENT_FROM_OTHER_TERMINAL: 'EVENT_FROM_OTHER_TERMINAL',
  LOCAL_SEQ_REUSED: 'LOCAL_SEQ_REUSED',
  SALE_ID_EXISTS: 'SALE_ID_EXISTS',
  UNSUPPORTED_EVENT_TYPE: 'UNSUPPORTED_EVENT_TYPE',
  UNSUPPORTED_PROTOCOL_VERSION: 'UNSUPPORTED_PROTOCOL_VERSION',
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  MISSING_DEPENDENCY: 'MISSING_DEPENDENCY',
  DEPENDENCY_TIMEOUT: 'DEPENDENCY_TIMEOUT',
  DUPLICATE_UNIQUE_VALUE: 'DUPLICATE_UNIQUE_VALUE',
  TECHNICAL_ERROR: 'TECHNICAL_ERROR',
} as const satisfies { [K in SyncErrorCode]: K };
registerEnumType(SYNC_ERROR_CODES, { name: 'SyncErrorCode' });

@InputType('SyncEventInput')
export class SyncEventInput implements SyncEvent {
  @Field() eventId!: string;
  @Field() terminalId!: string;
  @Field(() => Int) localSeq!: number;
  @Field() eventType!: string;
  @Field() aggregateType!: string;
  @Field() aggregateId!: string;
  @Field(() => JSONScalar) payload!: JsonValue;
  @Field(() => Int) protocolVersion!: number;
  @Field() occurredAt!: string;
}

@InputType('SyncPushInput')
export class SyncPushInput implements SyncPushRequest {
  @Field() terminalId!: string;
  @Field() deviceSentAt!: string;
  @Field() appVersion!: string;
  @Field(() => Int) protocolVersion!: number;
  @Field(() => [SyncEventInput]) events!: SyncEventInput[];
}

@ObjectType('SyncEventResult')
export class SyncEventResultObject implements SyncEventResult {
  @Field() eventId!: string;
  @Field(() => SyncEventStatusGql) status!: SyncEventStatus;
  @Field(() => SYNC_ERROR_CODES, { nullable: true }) error?: SyncErrorCode;
}

@ObjectType('SyncPushResult')
export class SyncPushResultObject implements SyncPushResponse {
  @Field() serverTime!: string;
  @Field(() => Int) serverProtocolMin!: number;
  @Field(() => [SyncEventResultObject]) results!: SyncEventResultObject[];
  @Field(() => String, { nullable: true }) lastReceivedSeq?: string | null;
  @Field(() => String, { nullable: true }) staleClearedAt?: string | null;
}

@ObjectType('SyncServerInfo')
export class SyncServerInfo {
  /** Hora del servidor (ISO 8601), para que la caja calcule su desfase. */
  @Field() serverTime!: string;
  @Field(() => Int) serverProtocolMin!: number;
  /**
   * Capacidades de este servidor (`SYNC_CAPABILITIES`). Texto y no enum: una
   * caja anterior ignora una capacidad que no conoce.
   */
  @Field(() => [String]) capabilities!: string[];
}
