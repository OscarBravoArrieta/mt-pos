# backend-tenancy

Tenancy del backend: la única librería que sabe cómo se llega a la base de cada cliente (CLAUDE.md, reglas 7 y 8). Diseño en `docs/arquitectura.md` §5.

- `TenantPrismaService`: `PrismaClient` del tenant de la petición, en un caché LRU con tope.
- `ControlPlaneTenantResolver`: busca la base del tenant en el plano de control y descifra su cadena (`ConnectionCipher`, AES-256-GCM).
- `EnvSingleTenantResolver`: un solo tenant desde `TENANT_DATABASE_URL`. Es el de la prueba offline y lo usa el backend hasta que el tenant llegue del JWT.

## Dos esquemas

| Esquema                | Base                   | Config                                  | URL de migraciones                  |
| ---------------------- | ---------------------- | --------------------------------------- | ----------------------------------- |
| `prisma/tenant`        | Una por cliente (Neon) | `prisma/tenant/prisma.config.ts`        | `TENANT_DATABASE_URL_DIRECT`        |
| `prisma/control-plane` | La central, única      | `prisma/control-plane/prisma.config.ts` | `CONTROL_PLANE_DATABASE_URL_DIRECT` |

Las URLs salen del `.env` de la raíz (ver `.env.example`), nunca del código (regla 13). Las migraciones usan la URL directa, sin pooler.

## Comandos

```sh
# Clientes generados (src/generated, ignorado por git)
npx nx run backend-tenancy:prisma-generate

# Plano de control
npx prisma migrate deploy --config libs/backend/tenancy/prisma/control-plane/prisma.config.ts
npx prisma migrate status --config libs/backend/tenancy/prisma/control-plane/prisma.config.ts

# Base de un cliente (la de desarrollo; a todos los clientes los migra el job en oleadas)
npx prisma migrate deploy --config libs/backend/tenancy/prisma/tenant/prisma.config.ts
```

## Migrar a todos los clientes (job por oleadas)

```sh
npx nx run app-backend:migrate-tenants -- --dry-run        # solo muestra el plan
npx nx run app-backend:migrate-tenants -- --started-by ana --description "agrega X"
```

- **Qué hace:** lee los tenants del plano de control, descifra su cadena directa y corre `prisma migrate deploy` en cada base. Va en dos olas: primero el canario, el 5 % (al menos uno), y luego el resto.
- **Verificación:** confirma en `_prisma_migrations` que estén todas las migraciones del repo.
- **Fallas:** si una ola falla, se detiene.
- **Opciones:** `--force` migra también a los que ya están al día; `--concurrency N` fija el paralelismo (por defecto, la mitad de los núcleos).
- **Variables:** `CONTROL_PLANE_DATABASE_URL` y `TENANT_SECRETS_KEYS` / `TENANT_SECRETS_ACTIVE_KEY`.
- **Un tenant en `localhost`** (Postgres en Docker) se conecta sin TLS; cualquier otro host exige TLS verificado.

Una migración nueva sigue el patrón expand/contract (regla 12): hay cajas offline con versiones anteriores.

**Generar el SQL sin base de datos.** `prisma migrate diff` necesita una URL configurada aunque no se conecte. Sin ella termina sin salida y con código 0, porque el motor falla en silencio. Basta una URL cualquiera:

```sh
CONTROL_PLANE_DATABASE_URL_DIRECT=postgresql://nadie@localhost:1/nada \
  npx prisma migrate diff --config libs/backend/tenancy/prisma/control-plane/prisma.config.ts \
  --from-empty --to-schema libs/backend/tenancy/prisma/control-plane/schema.prisma --script
```

## Pruebas

`npx nx test backend-tenancy` (Vitest).
