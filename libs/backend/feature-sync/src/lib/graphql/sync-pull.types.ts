import { Field, InputType, Int, ObjectType } from '@nestjs/graphql';
import type { JsonValue, SyncPullRequest } from '@mt-pos/shared-contracts';
import { JSONScalar } from './json.scalar';

// Tipos GraphQL del contrato de libs/shared/contracts/src/lib/sync-pull.ts.
// Los datos de cada cambio viajan como JSON: su forma la fija el contrato
// según `entity`.

@InputType('SyncPullInput')
export class SyncPullInput implements SyncPullRequest {
  @Field() terminalId!: string;
  @Field() sinceVersion!: string;
  @Field(() => Int, { nullable: true }) limit?: number;
}

@ObjectType('SyncChange')
export class SyncChangeObject {
  @Field() version!: string;
  @Field() entity!: string;
  @Field() entityId!: string;
  @Field(() => JSONScalar, { nullable: true }) data!: JsonValue | null;
}

@ObjectType('SyncPullResult')
export class SyncPullResultObject {
  @Field() serverTime!: string;
  @Field() toVersion!: string;
  @Field() hasMore!: boolean;
  @Field(() => [SyncChangeObject]) changes!: SyncChangeObject[];
  @Field(() => String, { nullable: true }) lastReceivedSeq?: string | null;
  @Field(() => String, { nullable: true }) staleClearedAt?: string | null;
}
