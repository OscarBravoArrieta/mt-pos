# Prueba de concepto Neon + Prisma: resultados

Fechas: 1 y 7 de diciembre de 2026. Criterio de `docs/arquitectura.md` §8: **crear 200 proyectos por API y medir arranque en frío, memoria por `PrismaClient` y tiempo de una migración en todos.** El 7 de diciembre se aprobó medir con 90 proyectos en el plan Free y proyectar a 200. El escalón real de 200 se hará antes de salir a producción, cuando se contrate el plan Scale.

**Resultado: superada, con salvedades.**

- **Se mantiene la base por cliente**, con un proyecto Neon por tenant y un `PrismaClient` por tenant.
- **Tres condiciones para producción** (sección 7):
  - el caché de clientes de `TenantPrismaService` necesita un tope (**hecho el 7 dic 2026**);
  - el job de migraciones corre en la región de Neon, con reintentos;
  - el escalón de 200 se verifica antes de producción.
- **El modelo híbrido (plan B de §5) no hace falta por ahora.**

El arnés y sus comandos están en `tools/neon-poc/README.md`.

## 1. Montaje

- **Proyectos:** se crean con la API v2 de Neon y una llave de organización, en `aws-us-east-2`, con Postgres 18.
  - Cómputo fijo de 0,25 CU. La suspensión es la del plan Free: 5 minutos, sin opción de cambiarla.
  - Todos llevan el prefijo `mtpos-poc-`, y la limpieza solo toca ese prefijo.
  - Al terminar se borraron los 97 proyectos de prueba.
- **Esquema real del tenant** (`libs/backend/tenancy/prisma/tenant`): 72 modelos y 2 migraciones. La inicial tiene 264 sentencias.
- **Origen:** un portátil de 8 núcleos en Colombia. Una consulta simple a `us-east-2` tarda unos 83 ms de ida y vuelta, y esa latencia domina los tiempos, igual que en la prueba offline (`offline.md` §4).
- **Regla 13:** el arnés no guarda URLs ni contraseñas. Las pide a la API cuando las necesita, las usa en memoria y limpia los errores antes de mostrarlos.

## 2. Creación de proyectos

97 proyectos en tres tandas, 5 en paralelo, sin errores. La tanda principal fue de 80 proyectos en 100 s, es decir, 1,25 s por proyecto en promedio.

| Medida (80 proyectos)                        | p50   | p95   | máx.   |
| -------------------------------------------- | ----- | ----- | ------ |
| Respuesta de `POST /projects`                | 0,3 s | 0,5 s | 4,6 s  |
| Cómputo listo (operaciones terminadas)       | 4,8 s | 8,1 s | 14,8 s |
| Primera consulta en el cómputo recién creado | 0,7 s | 0,8 s | 1,2 s  |

- **Proyección a 200:** unos 4 minutos con 5 en paralelo. La API admite 700 peticiones por minuto, y esta carga no se le acerca.
- **Un cliente nuevo** tiene su base lista en 5 a 15 s, más la migración inicial (sección 3). La meta del MVP es dejarlo operando en un día (§7): se cumple de sobra.
- **Límite del plan:** con 100 proyectos en la organización, Neon rechaza el siguiente con **HTTP 422 `PROJECTS_LIMIT_EXCEEDED`** («organization projects limit of 100 exceeded»).
  - El límite cuenta **todos** los proyectos de la organización, no solo los de clientes.
  - El job de altas debe reconocer ese código y avisar antes de dejar a un cliente a medias.
  - Free y Launch admiten 100 proyectos; Scale, 1.000.

## 3. Migraciones

Cada tenant se migra con `prisma migrate deploy`, como lo hará el job del plano de control.

- **Oleadas:**
  1. Un canario del 5 % de los tenants.
  2. Verificación: cada tenant tiene en `_prisma_migrations` todas las migraciones del conjunto.
  3. El resto.
- **Dos tipos de migración:**
  - **Inicial:** el esquema completo, 264 sentencias. Corre una sola vez por cliente, al crearlo.
  - **Expand:** una sintética de 3 sentencias (columna opcional, tabla nueva e índice), aplicada sobre una copia de las migraciones. Es la que se repite en cientos de bases.

| Migración, 90 tenants, 4 en paralelo | Total    | Por tenant p50 | Por tenant p95 | Fallas | Proyección a 200 |
| ------------------------------------ | -------- | -------------- | -------------- | ------ | ---------------- |
| Inicial (80 tenants nuevos)          | 11,7 min | 30 s           | 42 s           | 0      | ~26 min          |
| Expand (90 tenants)                  | 2,3 min  | 4,7 s          | 6,4 s          | 0      | **~5 min**       |

En la corrida inicial, 10 de los 90 tenants ya estaban migrados y no tenían nada pendiente: tardaron 5,5 s cada uno (p50). Las estadísticas los separan.

**Hallazgos:**

1. **Prisma aplica las sentencias una por una.**
   - Son unos 110 a 190 ms por sentencia: el viaje de red más el trabajo de Prisma en cada una. Desde Colombia, la migración inicial tarda de 30 a 50 s.
   - Desde la región de Neon, cada viaje dura milisegundos. Por eso, en producción **el job corre en la región de las bases**.
   - Si el alta de clientes necesita ser más rápida, la migración inicial se puede aplicar en un solo envío.
2. **En las migraciones pequeñas domina el costo fijo de la CLI.**
   - Cada tenant arranca un proceso de Prisma (unos 3 s solo de arranque) y su motor de esquema.
   - Por encima de 4 en paralelo, el equipo que corre el job se satura antes que Neon. Con 10 tenants y 10 en paralelo, cada no-op pasó de 4 s a 36 s.
   - El paralelismo del job se ajusta a los núcleos de la máquina que lo corre.
3. **Un cómputo suspendido puede no responder a tiempo.**
   - En la primera corrida, 1 de 10 tenants falló con `P1001` («no se alcanzó el servidor») mientras su cómputo despertaba.
   - El job debe usar `connect_timeout=30` y reintentar ante `P1001`. Con eso, ninguna de las corridas de 90 tenants necesitó reintentos ni tuvo fallas.

## 4. Memoria por `PrismaClient`

**Cómo se midió:**

- Con el `TenantPrismaService` real: un cliente por tenant, y cada cliente hace una consulta.
- El heap se mide después de forzar el recolector de basura.
- La memoria privada sale del sistema operativo. En Windows el RSS no es confiable, y ni el heap ni `external` cuentan la memoria de WebAssembly.
- Con más clientes que proyectos, varios clientes apuntan al mismo proyecto. La memoria que se mide es la del proceso.

| Clientes | Heap (10 proyectos) | Privada (10 proyectos) | Heap (90 proyectos)  | Privada (90 proyectos) |
| -------- | ------------------- | ---------------------- | -------------------- | ---------------------- |
| 0        | 26 MB               | 129 MB                 | 26 MB                | 117–141 MB             |
| 50       | 298 MB              | 567 MB                 | —                    | —                      |
| 90       | —                   | —                      | 511 MB               | 846 MB                 |
| 100      | 564 MB              | 904 MB                 | —                    | —                      |
| 200      | 1.091 MB            | 1.559 MB               | 1.095 MB             | 1.576–1.580 MB         |
| 500      | 2.682 MB            | 3.494 MB               | no llegó (ver abajo) | —                      |

- **Costo lineal:** 5,4 MB de heap y unos 6,7 MB de memoria privada por cliente, igual con 10 y con 90 proyectos.
- **El costo es del cliente, no de la conexión:**
  - Una conexión `pg` con TLS ocupa unos 20 KB.
  - Un `PrismaClient` sin conexiones ya ocupa 5,4 MB.
  - Cerrar las conexiones inactivas no libera nada.
- **Crece con el esquema:** el cliente del plano de control (11 modelos) ocupa 1,5 MB; el del tenant (72 modelos), 5,4 MB.
  - La causa está en el runtime de Prisma 7: cada instancia deserializa su propio `parameterizationSchema` y crea su propio caché de planes de consulta. Ninguna opción permite compartirlos.
  - Las cifras son un piso, porque el caché de planes crece con el uso.
- **Crear un cliente bloquea el hilo de Node:** 18 ms por cliente (p50), y 70 ms el primero.
  - Con 90 proyectos reales, pasar de 200 a 500 clientes falló dos veces con `08P01 Authentication timed out`.
  - En la misma prueba, 500 conexiones `pg` sin Prisma abrieron sin errores, así que el límite no es Neon.
  - La causa es el proceso: cientos de constructores seguidos y las pausas del recolector con 1 a 2 GB de heap dejan sin atender la autenticación.
- **Falla intermitente:** con 10 proyectos, una corrida cayó por encima de 200 clientes con `RuntimeError: unreachable` dentro del WebAssembly de Prisma. No se repitió.

**Consecuencia para el diseño:** `TenantPrismaService` guardaba los clientes en un `Map` sin límite. Necesitaba un **tope LRU** que cierre los clientes menos usados; ya lo tiene (sección 7).

- Como referencia, con 1 GB por réplica caben unos 150 tenants activos a la vez.
- Por encima de unos 200 clientes en un proceso aparecen las fallas de arriba.
- Con escala a cero y el patrón de uso de un POS, los tenants activos a la vez son una fracción del total.
- Para crecer sigue valiendo la mitigación de §5: varias réplicas con afinidad por tenant.

### Alternativa descartada: un solo `PrismaClient` que enruta por tenant

Se probó un prototipo: un solo cliente con un adaptador que manda cada consulta al pool `pg` del tenant que está en el contexto asíncrono (`tools/neon-poc/tenant-routing-adapter.ts`).

- **Memoria:** 500 tenants ocuparon 212 MB en total, contra 3,5 GB.
- **Aislamiento: no es seguro.** La verificación está en `tools/neon-poc/routing-check.ts`.
  - **Pasa:** 400 consultas crudas intercaladas entre tenants, transacciones interactivas en paralelo con rollback, y consultas sin tenant, que fallan como deben.
  - **Falla el lote de `findUnique`.** Prisma junta en un solo SQL los `findUnique` que llegan en el mismo instante. Cuatro búsquedas, dos del tenant A y dos del B, salieron en **un solo SQL hacia la base de A**. El tenant B leyó datos de otro cliente, sin ningún error.
  - **Falla la promesa perezosa.** Las consultas de modelo se ejecutan cuando alguien las espera, con el contexto de quien espera. Una consulta creada con el tenant A y esperada con el tenant B fue a la base de B.

Con un `PrismaClient` por tenant ninguno de los dos casos puede ocurrir, porque cada cliente está atado a su base. **Se mantiene el diseño de §5** (regla 7: aislamiento por construcción).

## 5. Arranque en frío

**Cómo se midió:**

- Se espera a que cada proyecto se suspenda. Con la suspensión de 5 minutos de Free, tardan entre 4,5 y 9 minutos desde la última actividad.
- Cada medición abre un cliente nuevo, como una petición del backend cuyo pool ya cerró sus conexiones.

| Medida, muestra de 20 de 90 proyectos                      | p50    | p95    | máx.   |
| ---------------------------------------------------------- | ------ | ------ | ------ |
| Primera consulta con el cómputo suspendido (frío)          | 1,26 s | 1,76 s | 1,84 s |
| Primera consulta con el cómputo despierto (conexión nueva) | 0,57 s | 0,65 s | 0,67 s |
| Consultas siguientes                                       | 77 ms  | 90 ms  | 138 ms |

La muestra de 10 proyectos del 1 de diciembre dio lo mismo: 1,22 s en frío y 0,64 s despierto.

- **Despertar un proyecto cuesta unos 0,7 s** más que abrir una conexión nueva, con un peor caso de 1,8 s en total. Solo lo paga la primera petición después de la pausa.
- **La caja no lo nota:** es offline-first y sincroniza en segundo plano (regla 1).
- **appAdmin:** la primera pantalla del día tarda un poco más.
- **appPublic (fase 3):** §5 ya prevé dejar un cómputo mínimo siempre encendido en los planes pagos.
- **Job de migraciones:** el despertar es la causa del `P1001` de la sección 3.

## 6. Salvedades: lo que no se probó tal cual dice el criterio

- **200 proyectos:** se midieron 90, que es el máximo que cabe en Free con los otros proyectos de la organización. La proyección a 200 sale de tiempos lineales medidos en 90 tenants. La memoria se midió hasta 500 clientes.
- **Suspensión de 1 minuto (Scale):** no se probó. El costo de despertar no debería cambiar, porque no depende de cuánto tiempo estuvo suspendido el proyecto.
- **Job en la región de Neon:** los tiempos son desde Colombia. Desde la región serán menores, pero no se midió.
- **Uso real del caché de planes:** la memoria se midió con `SELECT 1`. Con consultas de negocio, cada cliente ocupará algo más.

## 7. Condiciones para producción

1. **Tope LRU en `TenantPrismaService`** (`libs/backend/tenancy`): cerrar con `$disconnect` el cliente menos usado al pasar el tope. El tope se calcula con el presupuesto de memoria de cada réplica, a unos 7 MB por cliente. **Hecho el 7 dic 2026** (`client-cache.ts`):
   - **Configuración:** el tope es `TENANT_MAX_CLIENTS` (150 por defecto). Un valor inválido detiene el arranque.
   - **Margen de gracia:** el cliente desalojado se cierra pasados `TENANT_CLIENT_EVICTION_GRACE_MS` (30 s por defecto), para no cortar una petición que ya lo tenía. Si su tenant vuelve antes, se reutiliza.
   - **Verificación contra Neon:** con tope 2 y cuatro tenants, al vencer el margen `pg_stat_activity` solo mostraba las conexiones de los dos activos, y al apagar no quedaba ninguna.
   - **Regla para el código:** el cliente se pide en cada petición y no se guarda en un campo.
2. **Job de migraciones:**
   - corre en la región de las bases;
   - aplica oleadas con canario y verificación por nombre de migración;
   - usa `connect_timeout=30` y reintenta ante `P1001`;
   - ajusta el paralelismo a los núcleos de la máquina que lo corre.

   **Hecho el 9 dic 2026** (`libs/backend/tenancy/src/lib/migrations`, comando `npx nx run app-backend:migrate-tenants`). Se probó contra un Postgres 18 local con plano de control y cuatro bases, una con clave errónea:
   - **Canario:** si falla, el resto queda `SKIPPED` y no se toca. Si pasa, sigue la ola 2.
   - **Errores:** quedan en `MigrationRunTenant` sin host ni clave.
   - **Segunda corrida:** no despierta a los que ya están en la versión objetivo.
   - **Hallazgo de TLS:** el motor de migraciones de Prisma trata `sslmode=verify-full` como `prefer` y migró una base sin cifrar. Con `sslmode=require` solo, aceptó un certificado autofirmado de otro host. El job le pasa `sslmode=require&sslaccept=strict`, que rechaza ese certificado.
   - **Pendiente:** correrlo desde la región de Neon cuando se elija el hosting. La imagen debe llevar el CLI de Prisma y las carpetas de migraciones.

3. **Job de altas:** reconoce `PROJECTS_LIMIT_EXCEEDED` y avisa antes de dejar a un cliente a medias.

   **Hecho el 9 dic 2026** (`libs/backend/tenancy/src/lib/provisioning`, comando `npx nx run app-backend:provision-tenant`).
   - **Antes de crear nada** cuenta los proyectos con `GET /projects/count` y los compara con `NEON_PROJECTS_LIMIT`. Con una llave de organización, `GET /users/me` (el único que da `projects_limit`) responde «not allowed for organization API keys», así que el límite es configuración. Avisa cuando queda menos del 10 % de cupo.
   - **Un 422 tardío** (otra alta tomó el último cupo) deja el tenant en `PROVISIONING` sin base, con un mensaje que dice qué hacer. Volver a correr el alta sigue desde ahí.
   - **Idempotente:** el proyecto se llama `mtpos-<tenantId>` (sin datos del cliente) y se busca por nombre antes de crearlo, así que un alta que se cayó no deja proyectos huérfanos. Nunca borra proyectos por su cuenta.
   - **Prueba real** con plano de control en Docker y el proyecto en Neon Free: el alta completa tardó 35 s. Sin cupo, no creó nada. Una segunda corrida no cambió nada. Simulando una caída después de crear el proyecto, retomó y reutilizó el mismo proyecto. La cadena con pooler, descifrada por `ControlPlaneTenantResolver`, conectó con `verify-full` y vio las 73 tablas. El proyecto se borró al terminar.

4. **Escalón de 200 en Scale:** antes de producción, una tarde con `tools/neon-poc` para crear, migrar, medir y limpiar.
