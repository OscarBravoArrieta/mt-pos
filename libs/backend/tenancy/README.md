# backend-tenancy

Tenancy del backend: la única librería que sabe cómo se llega a la base de cada cliente (CLAUDE.md, reglas 7 y 8). Diseño en `docs/arquitectura.md` §5.

- `TenantPrismaService`: `PrismaClient` del tenant de la petición, en un caché LRU con tope.
- `ControlPlaneTenantResolver`: busca la base del tenant en el plano de control y descifra su cadena (`ConnectionCipher`, AES-256-GCM).
- `TenantProvisioningJob`: alta de un tenant (proyecto de Neon, cadenas cifradas, migración inicial).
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

## Dar de alta un cliente

```sh
npx nx run app-backend:provision-tenant -- --slug tienda-sol --legal-name "Tienda El Sol SAS" \
  --nit 900123456 --nit-dv 7 --business-type MINIMARKET --email admin@tiendasol.co [--phone 3001234567]
```

- **Qué hace:** registra el tenant en el plano de control, crea su proyecto de Neon (`mtpos-<tenantId>`), guarda las dos cadenas cifradas, aplica las migraciones y lo deja `ACTIVE`.
- **Sin cupo en Neon** no crea nada.
- **Si se cae a mitad de camino**, el tenant queda en `PROVISIONING`: el mismo comando, con los mismos datos, sigue desde donde quedó y reutiliza el proyecto si ya existía.
- **Variables:** las del job por oleadas más `NEON_API_KEY` y `NEON_REGION_ID`; opcionales `NEON_PROJECTS_LIMIT` (100), `NEON_MIN_CU` y `NEON_MAX_CU` (0,25).
- **Salida:** 0 si quedó `ACTIVE` o ya existía; 1 si falló; 2 si los datos o la configuración son inválidos.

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
