import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthzModule } from '@mt-pos/backend-authz';
import { AuthModule } from '@mt-pos/backend-feature-auth';
import { SyncModule } from '@mt-pos/backend-feature-sync';
import { TenancyModule } from '@mt-pos/backend-tenancy';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { formatGraphqlError } from './format-error';

@Module({
  imports: [
    // Tenant en el contexto de cada petición (reglas 7 y 8).
    TenancyModule,
    // Permisos por rol (CASL) de las personas: `@CheckAbility`.
    AuthzModule,
    // GraphQL code-first en /api/graphql; el esquema se genera en memoria.
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      sortSchema: true,
      useGlobalPrefix: true,
      // Sin stack traces ni detalles internos en las respuestas de error.
      includeStacktraceInErrorResponses: false,
      // Un error que no lanzamos a propósito (Prisma, pg…) sale genérico.
      formatError: formatGraphqlError,
    }),
    // Límite de intentos por IP: lo aplican solo los guards de autenticación
    // (`/api/auth/*`, `pairDevice`, `deviceToken`), cada uno con su límite.
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 10 }],
    }),
    AuthModule,
    SyncModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
