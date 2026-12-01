import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { SyncModule } from '@mt-pos/backend-feature-sync';
import { TenancyModule } from '@mt-pos/backend-tenancy';
import { AppController } from './app.controller';
import { AppService } from './app.service';

@Module({
  imports: [
    // Tenant en el contexto de cada petición (reglas 7 y 8).
    TenancyModule,
    // GraphQL code-first en /api/graphql; el esquema se genera en memoria.
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      sortSchema: true,
      useGlobalPrefix: true,
      // Sin stack traces ni detalles internos en las respuestas de error.
      includeStacktraceInErrorResponses: false,
    }),
    SyncModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
