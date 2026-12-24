# Tenancy: una base por cliente en Neon

Parte de la arquitectura (`docs/arquitectura.md`). Texto movido de §5 el 22 dic 2026, sin cambiar las decisiones: cada una conserva su fecha.

Se mantiene la base de datos por cliente, implementada como un proyecto de Neon por tenant, que es el modelo que Neon recomienda en su [guía de multitenancy](https://neon.com/faqs/postgres-services-saas-tenant-database-provisioning). Encima va una base central pequeña, el plano de control, que sabe dónde vive cada cliente.

**Por qué funciona en costo.** En Neon cada proyecto escala a cero cuando el cliente está inactivo, y un tenant inactivo solo paga almacenamiento. Un POS tiene picos (almuerzo, cierre de caja) y largos periodos quietos, así que encaja. Como referencia, [Jet Admin reportó en septiembre de 2026](https://www.jetadmin.io/blog/neon-pricing/) USD 0,106 por CU-hora en el plan Launch y USD 0,222 en Scale. Los límites de proyectos por plan cambian a menudo; hay que confirmarlos en la [página de precios](https://neon.com/pricing) antes de fijar el modelo comercial.

**Plano de control (base central).** Guarda tenants, planes, sucursales, dispositivos registrados, el id del proyecto Neon, la cadena de conexión cifrada y la versión de esquema de cada tenant. No guarda ventas.

**Cifrado de las cadenas de conexión (decidido el 7 dic 2026).**

- `TenantDatabase.pooledUrlEncrypted` y `directUrlEncrypted` se cifran con AES-256-GCM (`node:crypto`, sin dependencias).
- La llave maestra llega del secret manager del hosting como variable de entorno y nunca está en el repo.
- **Formato:** `v1:<idLlave>:<iv>:<tag>:<cifrado>`.
  - El id de la llave permite rotar sin cortar el servicio: se agrega la llave nueva, se vuelven a cifrar las cadenas y se retira la vieja.
  - El cifrado va atado al tenant y al tipo de cadena (datos autenticados): una cadena copiada a otro tenant no descifra.
- **Quién descifra:** solo `libs/backend/tenancy` (regla 7). Ningún error ni log lleva la cadena (regla 13).
- **Errores hacia el cliente:** GraphQL responde con su mensaje y su código solo los errores que el código lanza a propósito (`GraphQLError`, las `HttpException` de Nest) y los de la consulta misma. Cualquier otro (Prisma, `pg`, un `TypeError`) sale como `INTERNAL_SERVER_ERROR` con un mensaje genérico (`formatGraphqlError`, en `apps/app-backend`): su mensaje puede traer el host de la base, y `pairDevice` y `deviceToken` son públicas. El detalle queda en el log del servidor.
- **Job de migraciones:** es un comando del backend que corre en cualquier máquina. La región (la de Neon) se fija al desplegar, no en el código.

**Resolución del tenant por petición.**

1. El JWT trae `tenantId`, `userId` y `deviceId`.
2. Un guard de NestJS lo valida y lo guarda en `AsyncLocalStorage` (por ejemplo con `nestjs-cls`). Se evitan los providers con scope de petición porque recrean el grafo de dependencias en cada request.
3. `TenantPrismaService.client()` devuelve un `PrismaClient` desde un caché LRU por tenant, creado con la cadena _pooled_ de Neon y pocas conexiones por cliente. El caché tiene tope (`TENANT_MAX_CLIENTS`, 150 por defecto). El cliente desalojado se cierra tras un margen de gracia, para no cortar una petición en curso.
   - La cadena sale de `ControlPlaneTenantResolver`: busca `TenantDatabase` en el plano de control (`CONTROL_PLANE_DATABASE_URL`) y la descifra.
   - La cadena _pooled_ se entrega para tenants `ACTIVE` y `SUSPENDED`. El bloqueo del sync de un tenant suspendido lo aplica el módulo de sync, con aviso.
   - La cadena directa, solo para el job de migraciones y el alta, también se entrega en `PROVISIONING`.
   - Un tenant `CANCELLED` no tiene acceso.
4. Las habilidades CASL se calculan con el rol del usuario y se aplican con `@casl/prisma` sobre ese cliente.

**De dónde sale la cadena (`ControlPlaneTenantResolver`).** Busca la base del tenant en el plano de control y descifra su cadena.

| Estado del tenant | Cadena `pooled` (app)                                          | Cadena `direct` (migraciones y alta) |
| ----------------- | -------------------------------------------------------------- | ------------------------------------ |
| `PROVISIONING`    | No: la base no está lista                                      | Sí                                   |
| `ACTIVE`          | Sí                                                             | Sí                                   |
| `SUSPENDED`       | Sí: el bloqueo del sync lo aplica el módulo de sync, con aviso | Sí                                   |
| `CANCELLED`       | No                                                             | No                                   |

El backend en ejecución usa `ControlPlaneTenantResolver` con el tenant del JWT de la caja. El job de migraciones usa `resolveDirectDatabaseUrl` con ids explícitos. `EnvSingleTenantResolver` queda solo para las pruebas que van directo a una base.

**Alta de un cliente.** Comando portable `npx nx run app-backend:provision-tenant` (`libs/backend/tenancy/src/lib/provisioning`):

1. Valida los datos, incluido el dígito de verificación del NIT (`nitCheckDigit` en `libs/shared/fiscal-co`).
2. Comprueba el cupo de proyectos de Neon antes de crear nada (`NEON_PROJECTS_LIMIT`; la API no lo da con una llave de organización).
3. Registra el tenant en `PROVISIONING`.
4. Crea el proyecto `mtpos-<tenantId>` (o lo encuentra, si un intento anterior lo creó), espera el cómputo y guarda las dos cadenas cifradas.
5. Aplica la migración inicial con la misma lógica del job por oleadas y pasa el tenant a `ACTIVE`.

Si falla, el tenant queda en `PROVISIONING` y repetir el comando sigue desde el paso pendiente. El mismo slug con otro NIT, o al revés, es un conflicto. Un tenant cancelado no se reactiva por esta vía. El alta desde app-admin y la suscripción se construyen encima, como módulos de negocio.

**Migraciones a cientos de bases.**

- Un job del plano de control ejecuta `prisma migrate deploy` por tenant, en oleadas: 5 % de clientes, verificación, luego el resto. Registra la versión alcanzada por cada uno. Implementado en `libs/backend/tenancy/src/lib/migrations` como comando portable (`npx nx run app-backend:migrate-tenants`):
  - **Plan:** quedan fuera los `CANCELLED`, y los que ya están en la última migración se saltan salvo con `--force`. El canario son los ids más antiguos.
  - **Fallas:** si una ola tiene fallas no sigue, y lo pendiente queda `SKIPPED`. No arranca si hay una corrida sin cerrar.
  - **Registro:** cada corrida queda en `MigrationRun` / `MigrationRunTenant`, con errores sin datos de conexión.
  - **TLS:** la cadena entra al CLI de Prisma por el entorno del proceso hijo, nunca por argumentos, con `sslmode=require&sslaccept=strict`, porque el motor de Prisma no entiende `verify-full`.
  - **Código de salida:** 0 sin fallas, 1 con fallas, 2 por configuración inválida.
  - **Revisión de datos (decidido el 23 dic 2026, revisión del PR #41).** Una migración expand no corrige datos viejos que violan una regla nueva: fallar detendría la oleada, y corregirlos a ciegas puede ser peor. Los avisos de Postgres (`RAISE WARNING`) no salen de `prisma migrate deploy`. Por eso, después de migrar y verificar cada tenant, el job corre las consultas de `tenant-data-review.ts` (`TENANT_DATA_CHECKS`) y guarda lo hallado en `MigrationRunTenant.reviewFindings` (migración del plano de control `20261223130000_migration_review`).
    - Un hallazgo no hace fallar al tenant ni detiene la ola, y el código de salida no cambia. El comando lista al final los tenants con datos por revisar, y el log los marca con «POR REVISAR».
    - Si la revisión misma falla, queda como hallazgo («No se pudieron revisar los datos»), sin datos de conexión.
    - Hasta 20 hallazgos por consulta, los más nuevos primero; si se llega al tope, una línea lo dice.
    - Un hallazgo se da por revisado cerrando lo que señala (`active = false`): deja de salir en las corridas siguientes, para que los nuevos no se pierdan entre los mismos de siempre.
    - La revisión tiene tope (30 s para conectar, 60 s por consulta): si se vence, queda como hallazgo y el tenant no se queda en `RUNNING`.
    - Antes de tocar bases, el job comprueba que el plano de control tenga `reviewFindings`; si falta su migración, no arranca (código de salida 2). Los errores de `pg` traen la IP del servidor: se redacta como las URLs y los hosts.
    - Hoy revisa rangos DIAN solapados y rangos que perdieron su terminal (docs/specs/protocolo-sync.md, «Rangos que no se parten ni se solapan»). Toda migración que deje datos viejos sin corregir agrega aquí su consulta.
- **Orden de despliegue (decidido el 24 dic 2026, revisión de migraciones de la cadena #20–#63).** El backend lee y escribe las columnas que traen sus migraciones; desplegarlo antes deja sin servicio a todos los clientes, no a uno. Para cada versión:
  1. **Plano de control primero:** `npx nx run app-backend:migrate-control-plane` (`prisma migrate deploy` con la URL directa de `CONTROL_PLANE_DATABASE_URL_DIRECT`). Es una sola base: sin sus migraciones fallan el emparejamiento, el login de app-admin, la revocación y el sync de todas las cajas (`DeviceAccessGate`, vía `findDevice`, selecciona `staleClearedAt`). El job de tenants tampoco arranca sin `reviewFindings` (código 2).
  2. **Oleada de tenants** con `migrate-tenants`. La corrida debe cerrar sin `FAILED` ni `SKIPPED`: con un tenant sin migrar, el backend nuevo falla al guardar sus ventas (columnas nuevas de `SaleLineTax`) y al mandar sus rangos por `syncPull` (`NumberingRange.assignedAt`). Las ventas no se pierden (quedan `FAILED` y se reintentan), pero no sincronizan.
  3. **Backend**, solo cuando los dos pasos anteriores terminaron.
  4. **Cajas**, en cualquier momento después: usan solo lo que el servidor anuncia en `syncServerInfo` (docs/specs/protocolo-sync.md, «Capacidades del servidor»). Una caja que llega desde una versión anterior debe actualizarse con red si su migración local pide recargar desde 0 y le faltan datos para vender (docs/specs/protocolo-sync.md, «Primera descarga»).
  5. **Contract**, al final y en una versión aparte, cuando ninguna caja soportada ni ningún backend en servicio use lo viejo.

  Un paso que se salta o se invierte en una migración concreta lo dice su spec en negrilla, como `20261224120000_stale_base_clearance` en docs/specs/protocolo-sync.md.

- **Tope de espera por bloqueos (decidido el 24 dic 2026).** Las conexiones con que Prisma migra llevan `lock_timeout` de 10 s: los dos `prisma.config.ts` agregan `options=-c lock_timeout=10s` a la URL directa (`withMigrationLockTimeout`, `libs/backend/tenancy/src/lib/migrations/lock-timeout.ts`). Lo heredan `migrate-tenants`, `migrate-control-plane` y cualquier `prisma migrate` a mano; el backend en ejecución no.
  - **Por qué:** un `ALTER TABLE` que espera el bloqueo de una tabla ocupada (una transacción larga abierta) deja en fila detrás de él todo lo que usa esa tabla: el push de ventas de un tenant o, en el plano de control, el sync de todas las cajas. Es mejor que la migración se rinda.
  - **Cuando se vence:** Postgres revierte la migración entera y el tenant queda `FAILED`, así que la ola se detiene. Prisma la deja marcada como fallida (P3009) y no aplica nada más en esa base hasta que se marque: `prisma migrate resolve --rolled-back <migración> --config <prisma.config.ts>` con la URL directa de esa base, y luego se reanuda la corrida. El reintento automático ante `55P03` queda para después.
  - Una URL que ya fija `lock_timeout` en `options` se respeta: así se sube el tope para una migración que lo necesite.
- **Validar llaves fuera de la migración que las crea.** Prisma aplica cada archivo de migración en una sola transacción: un `DROP CONSTRAINT` deja la tabla en `ACCESS EXCLUSIVE` hasta el final del archivo, y un `VALIDATE CONSTRAINT` en el mismo archivo recorre la tabla sin dejar leer ni escribir. Una llave sobre una tabla grande se crea `NOT VALID` en una migración y se valida en otra (`SHARE UPDATE EXCLUSIVE`, que no frena escrituras), como `20261222120000_lot_restrict` y `20261224130000_lot_restrict_validate`. El subagente `revisor-migraciones` revisa esto y el resto de la regla 12.
- Toda migración sigue el patrón _expand/contract_: primero se agrega, luego se migra el código y al final se elimina lo viejo. Es obligatorio porque habrá cajas offline con versiones anteriores de la app sincronizando contra el esquema nuevo.
- El protocolo de sync lleva versión. El backend acepta al menos la versión anterior del cliente POS.

**Riesgos que la prueba de concepto debe medir.**

| Riesgo                                         | Qué medir                                        | Mitigación si falla                                                                             |
| ---------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Arranque en frío al despertar un proyecto      | Latencia de la primera consulta                  | La caja no lo nota (es offline-first); para appPublic, cómputo mínimo encendido en planes pagos |
| Memoria de muchos `PrismaClient` en un proceso | MB por cliente con 50, 200 y 500 tenants activos | Tamaño del LRU y varias réplicas del backend con afinidad por tenant                            |
| Tiempo total de una migración                  | Minutos para 200 proyectos                       | Más paralelismo en el job; ventanas nocturnas                                                   |
| Límite de proyectos del plan                   | Proyectos por organización                       | Plan de mayor volumen o modelo híbrido                                                          |

**Lo que midió la prueba (7 dic 2026, `docs/pruebas-de-concepto/neon.md`).**

- **Memoria por cliente:**
  - Cada `PrismaClient` del esquema del tenant ocupa unos 5,4 MB de heap y 7 MB de memoria del proceso, tenga o no conexiones abiertas.
  - Por eso el caché de `TenantPrismaService` lleva un tope LRU, calculado con el presupuesto de memoria de cada réplica (con 1 GB, unos 150 tenants activos).
  - Por encima de unos 200 clientes en un proceso aparecen fallas de autenticación por bloqueo del hilo.
- **Un solo `PrismaClient` que enrute por tenant se descartó:** Prisma junta en un lote los `findUnique` de tenants distintos y los manda a una sola base.
- **El job de migraciones:**
  - corre en la región de Neon;
  - usa `connect_timeout=30` y reintenta ante `P1001` (cómputo despertando);
  - verifica cada oleada por nombre de migración;
  - ajusta el paralelismo a los núcleos de su máquina.

  Una migración expand tomó 2,3 min en 90 tenants desde Colombia (unos 5 min proyectados para 200).

- **El límite de proyectos cuenta toda la organización:** al pasarlo, Neon responde `422 PROJECTS_LIMIT_EXCEEDED`.
- **Despertar un proyecto suspendido** suma unos 0,7 s a la primera consulta.

**Plan B.** Si la prueba no convence, el modelo híbrido es la salida: clientes pequeños en una base compartida con aislamiento por `tenantId` y Row Level Security, y clientes grandes en su propio proyecto. Para que el cambio sea barato, ningún módulo de negocio debe saber cómo se resuelve la conexión; solo `libs/backend/tenancy` lo sabe.
