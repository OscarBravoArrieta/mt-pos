import { Field, ID, ObjectType } from '@nestjs/graphql';

/** Regla CASL tal como la usa app-admin (`createAppAbility`). */
@ObjectType('PermissionRule')
export class PermissionRuleObject {
  @Field(() => [String]) action!: string[];
  @Field(() => [String]) subject!: string[];
  /** Condiciones de igualdad simple, como JSON (ya con el usuario puesto). */
  @Field(() => String, { nullable: true }) conditions?: string | null;
  @Field() inverted!: boolean;
}

@ObjectType('Me')
export class MeObject {
  @Field(() => ID) tenantId!: string;
  /** `User.id` en la base del comercio. */
  @Field(() => ID) userId!: string;
  @Field(() => [PermissionRuleObject]) rules!: PermissionRuleObject[];
}

@ObjectType('Role')
export class RoleObject {
  @Field(() => ID) id!: string;
  @Field() name!: string;
  @Field() isSystem!: boolean;
}
