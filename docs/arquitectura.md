# POS Especializado — Documento de Arquitectura y Alcance del MVP

Versión del 18 de noviembre de 2026 · exportado del documento de trabajo el 20 de noviembre de 2026

## Resumen

Se agrega una cuarta app, `appPos`, que vende, imprime y factura sin internet y sincroniza al volver la red. El resto del stack propuesto se mantiene: NestJS 12, Angular 22, Prisma y Neon con una base por cliente. El MVP se enfoca en minimercados y tiendas, con una sucursal y varias cajas.

```mermaid
flowchart TB
  subgraph Tienda["En la tienda (funciona sin internet)"]
    HW["Hardware<br/>Impresora ESC/POS, cajón<br/>Lector, báscula de etiqueta"]
    POS["appPos · caja principal<br/>Electron + SQLite cifrado<br/>Hub local para tabletas"]
    TAB["Tabletas Android<br/>appPos en Capacitor<br/>SQLite propio"]
    POS --> HW
    TAB --> POS
  end
  APPS["Otras apps<br/>appAdmin, appPublic<br/>appMovil (Ionic)"]
  BE["appBackend · NestJS 12<br/>GraphQL, sync, CASL<br/>Envía al proveedor tecnológico"]
  PT["Proveedor tecnológico<br/>firma y transmite"]
  DIAN["DIAN<br/>valida tiquete POS y factura<br/>48 h si hubo contingencia"]
  CP[("Plano de control<br/>tenants, dispositivos, versiones")]
  NEON[("Neon · un proyecto por cliente<br/>escala a cero")]
  POS -- "sync por GraphQL al volver la red" --> BE
  APPS --> BE
  BE --> PT --> DIAN
  BE --> CP
  BE --> NEON
```

La caja principal concentra el hardware y sirve de hub local a las tabletas; el backend envía los documentos al proveedor tecnológico (que firma y transmite a la DIAN) y resuelve en qué proyecto Neon vive cada cliente.

| Punto           | Decisión                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1. App de caja  | Nueva `appPos`: Angular 22 con Electron en escritorio y Capacitor en Android                                     |
| 2. Offline      | SQLite cifrado por caja, eventos inmutables con outbox, stock como suma de movimientos, un prefijo DIAN por caja |
| 3. Hardware     | Interfaz `HardwarePort`; ESC/POS generado en una librería compartida; datáfono integrado en fase 2               |
| 4. DIAN offline | XML y CUDE en la caja; un proveedor tecnológico firma y transmite dentro de las 48 h de contingencia             |
| 5. Neon         | Un proyecto por cliente, plano de control central, `PrismaClient` en caché por tenant, migraciones en oleadas    |
| 6. Versiones    | NestJS ^12.5 y Angular ^22 vigentes; el resto se fija al crear el repo                                           |

## 1. La app de caja (appPos): la pieza central

Se agrega una cuarta aplicación, `appPos`, que es el punto de venta del cajero, el mesero y la cocina. Es la única que debe vender sin internet y hablar con el hardware, así que define la arquitectura de todo lo demás.

| App              | Usuario                        | Plataforma                                                        | Offline                     | Hardware |
| ---------------- | ------------------------------ | ----------------------------------------------------------------- | --------------------------- | -------- |
| `appPos` (nueva) | Cajero, mesero, cocina         | Angular 22 + Electron (Windows/Linux) y Capacitor (Android, iPad) | Sí, total                   | Sí       |
| `appAdmin`       | Dueño, administrador, contador | Angular 22 web (TailAdmin)                                        | No (solo lectura en caché)  | No       |
| `appPublic`      | Cliente final                  | Angular 22 web, SSR                                               | No                          | No       |
| `appMovil`       | Cliente final                  | Ionic + Angular + Capacitor                                       | Parcial (catálogo en caché) | No       |
| `appBackend`     | —                              | NestJS 12 + GraphQL + Prisma                                      | —                           | —        |

**Decisión de plataforma para appPos.** Un solo código Angular con una capa de abstracción de hardware (`HardwarePort`) y dos envoltorios nativos:

- **Electron en escritorio.** La mayoría de cajas en Colombia son PC Windows con impresora USB, cajón por RJ11 y báscula serial. Electron da acceso directo a USB, puerto serie y red con librerías Node maduras, sin salir de TypeScript.
- **Capacitor en Android e iPad.** Para meseros con tableta y para terminales Android con impresora integrada. Se usan plugins nativos para Bluetooth, red y la impresora del equipo.
- **No se usa web pura como POS.** WebUSB y WebSerial no existen en Safari ni Firefox y piden permiso manual por dispositivo. El navegador queda solo como modo de respaldo (consulta y venta sin impresión).

Se descarta Tauri por ahora: obliga a escribir los drivers en Rust y el equipo es TypeScript.

**Estructura del monorrepo Nx.** La regla: las apps son delgadas y casi todo vive en `libs/`, etiquetado por ámbito para que Nx impida dependencias indebidas (por ejemplo, que `appPublic` importe código fiscal).

```
apps/
  app-backend/        NestJS 12, GraphQL code-first
  app-pos/            Angular 22 (shell común)
  app-pos-desktop/    Electron (main + preload, drivers Node)
  app-pos-mobile/     Capacitor (Android / iOS)
  app-admin/          Angular 22 + TailAdmin
  app-public/         Angular 22 SSR + TailAdmin
  app-movil/          Ionic + Capacitor
libs/
  shared/domain/      Entidades, value objects, reglas puras (sin framework)
  shared/contracts/   Tipos GraphQL generados, DTOs, eventos de sync
  shared/tax/         Motor de impuestos (IVA, INC, saludables, retenciones)
  shared/fiscal-co/   XML UBL, CUFE/CUDE, QR, cliente del proveedor (Colombia)
  shared/ui/          Componentes Tailwind/TailAdmin
  pos/sync/           Outbox, cliente de sync, resolución de conflictos
  pos/local-db/       SQLite + migraciones locales
  pos/hardware/       HardwarePort + adaptadores (ESC/POS, cajón, báscula)
  pos/feature-*/      Venta, caja, mesas, comandas, KDS
  shared/authz/       Vocabulario CASL, roles de sistema y reglas (caja, admin y backend)
  backend/tenancy/    Resolución de tenant y PrismaClient por tenant
  backend/authz/      Habilidades CASL del backend (@CheckAbility, accessibleBy)
  backend/feature-*/  Inventario, catálogo, CRM, reportes, fiscal
```

El motor de impuestos y el módulo fiscal viven en `shared/` porque se ejecutan en dos lugares: en la caja (offline) y en el backend (validación y reproceso). Deben dar exactamente el mismo resultado en ambos.

**Librerías: no compilables y con tres dimensiones de tags.** Las libs no tienen target `build`: cada app compila su código fuente con su propio bundler y las resuelve por path alias en `tsconfig.base.json` (`@mt-pos/<carpeta>-<nombre>`, p. ej. `@mt-pos/shared-tax`). Cada proyecto lleva tres tags y `@nx/enforce-module-boundaries` (en `eslint.config.mjs`) los hace cumplir:

| Tag         | Valores                                                 | Regla                                                                                                                                                                                                                                                                                                                                        |
| ----------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scope:`    | `shared`, `pos`, `backend`, `admin`, `public`, `movil`  | Cada app usa lo suyo y `shared`. `public` y `movil` no usan `pos` ni `domain:fiscal`.                                                                                                                                                                                                                                                        |
| `type:`     | `app`, `feature`, `ui`, `data-access`, `domain`, `util` | Las capas solo dependen hacia abajo: feature → ui / data-access → domain → util.                                                                                                                                                                                                                                                             |
| `platform:` | `agnostic`, `angular`, `node`, `capacitor`              | `agnostic` es TypeScript puro: no importa Angular, Ionic, Capacitor, NestJS, Prisma, Electron, rxjs ni módulos de Node, y su `tsconfig` no incluye `dom`. `angular` y `node` no se mezclan. `capacitor` corre en el WebView de la caja Android (`libs/pos/mobile-runtime`): no depende de `angular` ni de `node`, y `node` no depende de él. |

`shared/domain`, `contracts`, `tax` y `fiscal-co` son `platform:agnostic`; por eso dan el mismo resultado en la caja y en el backend. Lo que necesite un runtime concreto (hash, SQLite, impresora) entra por un puerto definido en la lib agnóstica y lo implementa la app o una lib `angular`/`node`. Las libs nuevas de TypeScript puro se generan con `nx g @nx/js:library` (valores por defecto en `nx.json`).

## 2. Offline-first: la caja es la fuente de verdad de sus ventas

Cada caja tiene su propia base SQLite y registra todo como eventos inmutables. La nube consolida, pero nunca rechaza una venta: la venta ya ocurrió en el mundo real.

**Base local.** SQLite cifrado con SQLCipher en ambos envoltorios (`better-sqlite3` en Electron, `@capacitor-community/sqlite` en móvil). El driver de Android es asíncrono: `AsyncSqliteLocalDatabase` (`libs/pos/local-db`) cumple el mismo contrato que el de escritorio, ejecuta las operaciones de cada transacción en orden y espera las que estén en vuelo antes del commit. Las migraciones locales viven en `libs/pos/local-db` y se versionan junto con el esquema Prisma. La caja guarda solo lo que su sucursal necesita:

| Dato                                            | Dirección      | Quién gana en conflicto                              |
| ----------------------------------------------- | -------------- | ---------------------------------------------------- |
| Ventas, pagos, anulaciones, movimientos de caja | Caja → nube    | La caja (hechos inmutables)                          |
| Movimientos de inventario (kardex)              | Caja → nube    | Se suman, no se sobrescriben                         |
| Turnos y arqueos                                | Caja → nube    | La caja dueña del turno                              |
| Clientes creados en caja                        | Ambos sentidos | Último cambio por campo; se deduplica por NIT/cédula |
| Catálogo, precios, impuestos, promociones       | Nube → caja    | La nube (se editan en appAdmin)                      |
| Usuarios y reglas CASL                          | Nube → caja    | La nube                                              |
| Rangos de numeración DIAN                       | Nube → caja    | La nube asigna, la caja consume                      |

**Protocolo de sincronización.**

1. Cada operación local se guarda en una tabla `outbox` con id UUIDv7, `terminalId`, secuencia local y hora del dispositivo, en la misma transacción que el cambio.
2. Un worker envía lotes con la mutación `syncPush`. El servidor es idempotente: un evento repetido se ignora por su id. Detalle del lote y de los casos de idempotencia en «Lote de `syncPush`», más abajo.
3. El servidor escribe cada cambio de datos maestros en un `change_log` con versión creciente por tenant.
4. La caja pide `syncPull(desdeVersion)` y aplica los cambios. Una suscripción GraphQL solo avisa que hay novedades; los datos siempre llegan por pull.
5. Si la caja estuvo offline más de lo que guarda el `change_log`, hace una recarga completa del catálogo.

**`syncPull` (decidido el 11 dic 2026; tipos en `libs/shared/contracts/src/lib/sync-pull.ts`):**

- **Bitácora.** Triggers de Postgres escriben `ChangeLog` en la misma transacción que el cambio. Así ningún camino de escritura se la salta: ni app-admin ni los scripts. Cubren la terminal, las variantes (y su producto), los medios de pago, los rangos DIAN, las tarifas de impuestos, los códigos de barras, los formatos de la etiqueta de báscula, los usuarios con su PIN y los roles. Mover solo `nextNumber` de un rango no se anota. Asignar o quitar un impuesto a un producto anota sus variantes; cambiar un impuesto anota todas sus tarifas.
- **Orden de commit.** Quien escribe en la bitácora toma antes un bloqueo de transacción (`pg_advisory_xact_lock`), una vez por sentencia y antes de tocar filas. Así las versiones se ven en orden de commit, y la caja no se salta una versión que se confirmó tarde. Las escrituras de datos maestros de un tenant van en fila; las ventas no pasan por ahí.
- **Consulta.** `syncPull(terminalId, sinceVersion, limit)` devuelve `{ toVersion, hasMore, changes[] }`.
  - Cada cambio trae la fila vigente, una sola vez por página y en orden de versión.
  - Solo llega lo global, lo de la sucursal de la caja, su propia terminal y sus rangos. Un rango de otra terminal llega sin datos.
  - **Rangos: no se mueven, se parten (decidido el 17 dic 2026; regla 6).**
    - Un rango asignado a una terminal no cambia de terminal: el trigger `NumberingRange_keep_terminal` lo rechaza (migración `20261217180000_numbering_range_keeps_terminal`). El servidor no sabe cuántos números consumió la caja, porque `nextNumber` lo mueve solo la venta y puede haber ventas sin red. Si el rango pasara a otra caja, esa caja repetiría números. Para pasar números a otra caja, se cierra el rango en la anterior y se crea uno nuevo, con otro `rangeFrom`. app-admin debe ofrecer esa operación y no la de mover.
    - Se permite asignar un rango sin terminal, si ningún documento fiscal lo usó, y que un rango quede sin terminal porque su terminal se borró. Una terminal con ventas sincronizadas no se puede borrar (`Sale` la referencia con `RESTRICT`).
    - Cuando un rango cambia de terminal en esos casos, se anota además como global (`branchId` nulo). Le llega a todas las cajas, pero solo la dueña recibe los datos; las demás lo desactivan o no tienen nada que desactivar. Si una terminal cambia de sucursal, sus rangos se anotan con la nueva, para que la carga desde 0 los traiga (migración `20261217170000_change_log_range_moves`, que además rellenó una fila global por rango).
  - Con `sinceVersion = 0` llega todo: es la carga inicial. La migración rellenó la bitácora con lo que ya existía. La compactación (abajo) no cambia eso: esa misma consulta sirve de recarga completa mientras no se poden las filas de borrado.
- **En la caja.** Cada página se aplica en una transacción local junto con `sync_state.last_pulled_version`.
  - La página que trae su terminal enrola la caja (`terminal_config`). En una caja nueva no suele ser la primera: su terminal se creó después que el catálogo, y lo creado después (sus rangos DIAN, productos nuevos) llega en páginas posteriores.
  - **Primera descarga (decidido el 18 dic 2026).** La caja enrolada no vende hasta terminar su primera descarga completa: la última página (sin `hasMore`) marca `sync_state.initial_pull_at` en la misma transacción. Mientras tanto, la venta se rechaza con `INITIAL_PULL_PENDING` sin escribir nada, y app-pos muestra «Descargando sus datos del servidor…» (`SyncStatus.ready` falso). Si la red se corta a mitad, la caja sigue así hasta completarla. Es la única excepción a vender sin red (regla 1): una caja que nunca terminó de descargar puede no tener productos ni rango DIAN. Se marca una sola vez; una recarga desde 0 por cambio de sucursal no la quita. La migración local 9 dio por descargadas las cajas que ya estaban enroladas, salvo las que tenían una recarga desde 0 pendiente (`last_pulled_version = 0`): una caja que salta desde antes de la migración local 5 no tiene los impuestos de sus productos y vendería todo como excluido, así que no vende hasta completar la recarga, aunque no haya red (decidido el 19 dic 2026). Toda migración local futura que pida recargar desde 0 porque a la caja le faltan datos para vender bien debe borrar también `initial_pull_at`. Incluso da por descargada una que se actualizó a mitad de su primera descarga: esa queda como antes (sin rango, la venta falla con `NO_NUMBERING_RANGE`), en vez de bloquear sin red a cajas que ya vendían. Si la caja tiene además un problema pasajero (sin red, servidor, sesión o comercio suspendido), app-pos dice que aún no puede vender, no el aviso de ese problema.
  - La terminal trae `active`, pero la caja no lo usa (decidido el 18 dic 2026): una terminal inactiva o borrada en el servidor sigue vendiendo. Para detener una caja se revoca (§5, punto 7).
  - Lo borrado queda inactivo, nunca se borra.
  - Un rango nuevo abre su `numbering_cursor`. Uno existente solo cambia tope, vigencia y estado; `next_number` lo mueve únicamente la venta (regla 6).
- **Impuestos (decidido el 12 dic 2026).**
  - Llegan todas las versiones de cada tarifa (`TaxRate`, global), con el código, la clase y el código DIAN de su impuesto. Así una tarifa futura ya está en la caja cuando entra en vigencia.
  - Cada variante trae `taxes: [{ taxId, rateId }]`, los impuestos de su producto.
  - Al vender, la caja resuelve con `shared/tax` la versión de la serie vigente a la fecha de la venta (medianoche de Colombia). La línea guarda copia en `sale_line_tax` y la envía en `SaleCompleted`.
  - La copia lleva la versión aplicada (`rateId`), el cálculo y la unidad gravada (decidido el 19 dic 2026; migración local 10 y `20261219150000_sale_line_tax_rate_copy`, sin llave foránea a `TaxRate`). El servidor no recalcula, pero revisa la copia contra sus sumas y contra el `Tax` y el `TaxRate` que nombra; lo que no cuadra se aplica igual y queda como incidencia en `SyncConflict`. Detalle en `docs/specs/motor-impuestos.md` §3.
  - Un producto sin impuestos asignados queda excluido.
  - La venta se rechaza sin escribir nada ni consumir el consecutivo en estos casos:
    - Con `TAX_NOT_CONFIGURED`: la tarifa asignada no existe; su serie no tiene una versión vigente; hay dos versiones vigentes a la vez; o la tarifa trae una clase o un cálculo que esa versión de la caja no conoce.
    - Con `TAX_EXCEEDS_PRICE`: el impuesto por unidad supera el precio.
  - Nunca se consulta la red.
  - Borrar un impuesto sin quitarlo de sus productos bloquea la venta de esos productos en todas las cajas. app-admin debe impedirlo o avisarlo.
  - La línea copia también la clase y el código DIAN del tributo, para armar el documento fiscal con lo que regía al vender. Viajan en `SaleCompletedTax` (`kind`, `dianTaxCode`) y quedan en `SaleLineTax`. Son opcionales: las ventas de cajas anteriores quedan con nulo.
  - La migración local 5 vuelve a pedir el pull desde 0: una caja con la versión anterior ya había pasado de largo las tarifas.
  - La migración del servidor toma el bloqueo de la bitácora antes del relleno.
  - Pendiente: que el servidor exija que la vigencia empiece a medianoche de Colombia (por ejemplo con un `CHECK` en `TaxRate` o una validación en app-admin).
  - Alcance actual: IVA, INC e INC de bolsas. Los saludables van en otra entrega.
- **Códigos de barras (decidido el 12 dic 2026).**
  - `Barcode` es global, como las variantes: variante, código, clase y `packQuantity`. Lo borrado llega inactivo.
  - `ScaleLabelFormat` es de la sucursal (ver §3). Uno apagado llega con `active: false`. Uno borrado, o que pasó a otra sucursal, llega sin datos y la caja lo quita: es configuración y ninguna venta lo referencia.
  - Si la terminal cambia de sucursal, la caja quita todos sus formatos y vuelve a pedir el pull desde 0. Los de la sucursal nueva tienen versiones que ya había pasado.
  - En la caja quedan en `barcode` y `scale_label_format` (migración local 6, que vuelve a pedir el pull desde 0, como la 5).
  - El servidor consulta cada entidad solo si la página la trae: una base que todavía no recibe la migración de los formatos sigue respondiendo.
- **Compactación (decidido el 17 dic 2026).**
  - `npx nx run app-backend:compact-change-log -- --tenant <slug> | --all [--older-than-days 30] [--batch-size N]` borra cada fila de `ChangeLog` de más de 30 días que tiene otra más nueva de la misma `(entity, entityId, branchId)`, con el `branchId` nulo como un valor más. De cada grupo queda solo la más nueva. Código en `libs/backend/feature-sync/src/lib/change-log/change-log-compaction.ts`.
  - Ninguna caja necesita recargar. La página trae la fila vigente, no la histórica, y la fila que queda tiene una versión mayor que las borradas: desde cualquier versión, al terminar de paginar, la caja queda igual.
  - Se agrupa también por sucursal: un formato de báscula que cambia de sucursal deja una fila con la anterior, y esa fila es la que le avisa a la caja de esa sucursal que el formato salió.
  - **Horizonte de 30 días.** Lo que sí cambia es el estado entre páginas. Sin compactar, lo que una entidad referencia (la tarifa de una variante, la variante de un código de barras, el rol de un usuario) llega antes o en la misma página. Compactada, la referencia puede quedar con una versión posterior. Si la caja aplica una página y pierde la red, esa venta se rechaza (`TAX_NOT_CONFIGURED`, código desconocido, cajero sin permisos) hasta la siguiente. Falla cerrada, pero va contra la regla 1. Por eso solo se borran filas de más de 30 días, con el reloj de la base: ese estado queda para la carga inicial, los pulls desde 0 de las migraciones locales y las cajas que llevan más de 30 días sin red. La base local no tiene llaves foráneas en los datos maestros, y la venta resuelve las referencias al vender.
  - Revisa hasta la versión mayor anterior al horizonte al empezar, por lotes de versiones (10.000 por defecto), cada uno en su sentencia. No toma el bloqueo de la bitácora: borrar una fila que tiene otra más nueva no cambia el orden de commit. Se puede correr en horario de venta, y repetirla no cambia nada.
  - Con `--all` recorre los comercios `ACTIVE` y `SUSPENDED` uno tras otro; el fallo de uno no detiene a los demás (salida 1).
  - Índice `(entity, entityId, version)` (migración `20261217150000_change_log_compaction_index`, solo agrega). Sin él cada lote sería lentísimo: un tenant que aún no recibe la migración falla con `INDEX_MISSING` sin tocar nada, y con `--all` se reporta y se sigue con el siguiente.
  - Por ahora se corre a mano. Programarla y podar las filas de borrado son otra entrega.

**Lote de `syncPush`** (decidido el 30 nov 2026; tipos en `libs/shared/contracts/src/lib/sync-push.ts`):

- **Envío:** `{ terminalId, deviceSentAt, appVersion, protocolVersion, events[] }`, con los eventos en orden de `localSeq`.
- **Respuesta:** `{ serverTime, serverProtocolMin, results[] }`; cada resultado es `{ eventId, status, error? }`.
- **Estados:**
  - `APPLIED`: aplicado, ahora o antes (duplicado).
  - `REJECTED`: regla de negocio; queda para revisión.
  - `FAILED`: error técnico; la caja reintenta.
  - `CONFLICT`: misma `(terminalId, localSeq)` con otro `eventId`, o el mismo `eventId` desde otra terminal; queda para revisión y la caja sigue con los eventos siguientes.
- Los casos de idempotencia del servidor están en la skill `.claude/skills/nuevo-evento-sync`.

**Capacidades del servidor** (decidido el 15 dic 2026; `SYNC_CAPABILITIES` en `libs/shared/contracts/src/lib/sync-capabilities.ts`):

- `syncServerInfo` responde `{ serverTime, serverProtocolMin, capabilities[] }`. Cada capacidad es un texto que nombra un campo opcional del protocolo: hoy `lastReceivedSeq` (respuesta de `syncPush` y `syncPull`) y `pairingLastLocalSeq` (entrada de `pairDevice`).
- Regla: todo campo opcional nuevo que la caja pida al servidor o le envíe se anuncia como capacidad, y la caja solo lo usa si el servidor lo anunció. Un backend anterior rechaza la consulta entera por un campo que no conoce; así una caja nueva sigue sincronizando y emparejándose, y no hace falta desplegar el backend antes que las cajas (regla 12).
- Van como texto y no como enum de GraphQL: una caja anterior ignora una capacidad que no conoce en vez de fallar.
- La caja guarda en memoria las capacidades del último latido (corre antes de cada envío). Mientras no las conoce, no pide campos opcionales; si el latido falla, conserva las que ya sabía. Un latido con error del servidor no detiene el envío: si es el primero tras arrancar, ese ciclo va sin `lastReceivedSeq` y una base restaurada se marca en el siguiente (unos 15 s), salvo que antes llegue `LOCAL_SEQ_REUSED`.
- `pairDevice` consulta antes `syncServerInfo` (es pública) solo si la caja tiene terminal enrolada, que es cuando enviaría `lastLocalSeq`.
- Un cambio que la caja no puede omitir no es una capacidad: sube `SYNC_PROTOCOL_VERSION`.
- Límite: el campo `capabilities` existe desde el primer despliegue; no hay respaldo para un backend sin él. Ese backend rechazaría `syncServerInfo` entero: la caja no mediría el reloj y no podría volver a emparejarse con terminal enrolada. Si algún día hace falta, el respaldo es reintentar sin `capabilities` solo ante `GRAPHQL_VALIDATION_FAILED`.

**Eventos que el servidor no puede aplicar de inmediato** (decidido el 1 dic 2026):

- **Dependencia pendiente:** si una venta llega antes que algo de lo que depende (su turno abierto offline, un producto o un medio de pago que aún no está en la nube), el servidor responde `FAILED` con el código `MISSING_DEPENDENCY` y la caja reintenta. Cuando la dependencia llega, la venta se aplica. Si pasan 24 horas desde el primer intento, pasa a revisión (`REJECTED`, `DEPENDENCY_TIMEOUT`). Ninguna venta válida se pierde por el orden de llegada.
- **Consecutivo DIAN repetido:** la venta, sus pagos y su movimiento de inventario se aplican igual, porque la venta ocurrió y el stock debe seguir siendo la suma real de movimientos. Solo el documento fiscal no se crea: queda como incidencia en `SyncConflict` para revisión fiscal antes de transmitirlo a la DIAN.
- Al cliente solo le llega un código corto (`SyncErrorCode` en `libs/shared/contracts`); el detalle queda en el servidor.

**Caja que pierde su base local** (decidido el 30 nov 2026): se vuelve a enrolar como una terminal nueva, con otro `terminalId`, su propia secuencia `local_seq` desde 1 y su propio rango DIAN. La terminal anterior se da de baja en appAdmin. Así ningún `(terminalId, localSeq)` se repite, aunque se hayan perdido eventos sin enviar.

**Stock sin conflictos.** El stock no se guarda como un número que se sobrescribe. Es la suma de movimientos del kardex. Dos cajas que venden el mismo producto offline generan dos movimientos y ambos se suman sin conflicto. Se permite stock negativo offline; al sincronizar se genera una alerta para revisión. Para lotes y vencimientos, la caja asigna por FEFO localmente y la nube concilia si el lote ya no existía.

**Saldo de inventario** (decidido el 15 dic 2026). El servidor materializa `StockBalance` en la misma transacción en que registra cada `InventoryMovement` (regla 5), con `applyStockMovements` de `libs/backend/feature-sync`. Es la única forma de escribir el saldo; todo evento de inventario nuevo (ajustes, compras, devoluciones) la usa.

- **Suma en la base.** Un upsert por llave (bodega, variante, lote) con `quantity = quantity + x` contra el único `NULLS NOT DISTINCT`. Dos cajas que venden la misma variante se esperan en el bloqueo de la fila y ninguna pisa a la otra, en READ COMMITTED. Va en SQL: Prisma no expresa ese incremento.
- **Sin interbloqueos.** Las llaves de un evento se agrupan (uuid en minúsculas) y se actualizan siempre en el mismo orden. Si Postgres igual deshace la transacción por interbloqueo o serialización (`40P01`, `40001`), el push reintenta el evento (hasta 3 intentos). Prisma entrega esos errores como `P2034` desde sus consultas y como `P2010` desde el SQL directo, con el código de Postgres adentro: se reconocen los dos.
- **Decimales.** Cada movimiento se redondea a 4 decimales antes de sumar, como lo guarda su columna, para que el saldo sea exactamente la suma. Una cantidad fuera de `Decimal(18,4)` es `REJECTED` (`INVALID_PAYLOAD`).
- **Transacción vencida.** Si un evento espera un bloqueo más que su transacción (20 s; p. ej. durante una conciliación con `--fix`), queda `FAILED` y la caja reintenta. Nunca `REJECTED`: la venta es válida.
- **Costo promedio.** Una venta no lo cambia y un saldo nuevo arranca en 0. Pendiente con el módulo de inventario: moverlo con las entradas y valorizar la venta al costo promedio (hoy la caja envía `unitCost` 0).
- **Saldo negativo.** Se registra igual (venta sin stock offline). La alerta de revisión llega con el módulo de inventario y las alertas de mínimo (`StockPolicy`); mientras tanto, `reconcile-stock` lo lista.
- **Lotes.** Las ventas llegan sin lote y quedan en el saldo con `lotId` nulo. Cuando la caja asigne lote por FEFO, el mismo helper lo lleva por lote. Un lote con movimientos, saldo o líneas no se borra: las llaves foráneas son `ON DELETE RESTRICT` y el lote se retira con `deletedAt` (migración `20261222120000_lot_restrict`). Con `SET NULL`, borrar el lote pasaba sus movimientos a `lotId` nulo y chocaba con el saldo sin lote en el único. Una venta trae una cantidad negativa de a lo sumo 4 decimales; otra cosa es `INVALID_PAYLOAD`. El índice `NULLS NOT DISTINCT` lo verifica una prueba contra la base: si `prisma migrate diff` lo recrea sin esa cláusula, falla.
- **Conciliación.** `npx nx run app-backend:reconcile-stock -- --tenant <slug> [--variant <id>] [--fix]` compara cada saldo con la suma de sus movimientos y lista diferencias y negativos. Con `--fix` reconstruye desde los movimientos, en una sola sentencia y dentro de una transacción que bloquea `StockBalance` contra escrituras (con `lock_timeout` de 5 s y `statement_timeout` de 60 s): un `syncPush` que llegue mientras tanto espera y suma después. Sirve para las bases con movimientos de antes del saldo y para soporte. El `--fix` de todo el comercio se corre fuera del horario de venta.
- El saldo no viaja a la caja por `syncPull`: la caja no lo necesita para vender.

**Consecutivos sin coordinación.** Cada caja tiene su propio prefijo y rango de numeración autorizado por la DIAN. Así dos cajas nunca compiten por el mismo número, ni siquiera offline. La nube vigila el rango y alerta cuando quede menos del 20 %.

**Restaurantes sin internet.** Mesero, caja y cocina deben seguir comunicándose aunque se caiga internet. La caja principal (Electron) actúa como hub local: expone un servidor WebSocket en la red del local, las tabletas y la pantalla de cocina se conectan a él, y solo el hub sincroniza con la nube. Si el hub se apaga, cada tableta sigue tomando pedidos y los entrega cuando vuelva.

**Reloj.** Se guardan dos horas por evento: la del dispositivo y la de recepción en el servidor. La caja compara su reloj con el servidor al sincronizar y bloquea la venta si la diferencia supera 5 minutos, porque la hora es parte del CUDE. La comparación usa `deviceSentAt` del lote contra `serverTime` de la respuesta, nunca la hora de un evento: una venta hecha offline a las 10:00 y enviada a las 14:00 no es desfase.

## 3. Hardware: una interfaz, varios adaptadores

La app Angular nunca habla con un dispositivo directamente. Llama a `HardwarePort` (imprimir, abrir cajón, leer peso, cobrar con datáfono) y cada envoltorio nativo implementa los adaptadores que puede soportar.

| Dispositivo               | Escritorio (Electron)           | Android (Capacitor)                            | iPad (Capacitor)       | Fase   |
| ------------------------- | ------------------------------- | ---------------------------------------------- | ---------------------- | ------ |
| Impresora térmica ESC/POS | USB, red (TCP 9100), serie      | Red, Bluetooth, impresora integrada del equipo | Solo red               | MVP    |
| Cajón monedero            | Pulso por la impresora (RJ11)   | Pulso por la impresora                         | Pulso por la impresora | MVP    |
| Lector de códigos         | Teclado HID                     | Teclado HID o cámara                           | Teclado HID o cámara   | MVP    |
| Báscula con etiqueta      | Código EAN-13 con peso o precio | Igual                                          | Igual                  | MVP    |
| Báscula conectada         | Serie / USB-serie               | Bluetooth (según modelo)                       | No                     | Fase 2 |
| Datáfono integrado        | SDK del adquirente              | SDK del adquirente                             | No                     | Fase 2 |

**Decisiones concretas.**

- **Los bytes ESC/POS se generan en una librería compartida**, no en el driver. Una plantilla del tiquete produce bytes para 58 u 80 mm, con página de códigos para tildes y ñ, y el QR fiscal con el comando nativo de la impresora (o imagen ráster si no lo soporta). El adaptador solo envía bytes.
- **El cajón se abre con un pulso desde la impresora.** Es la conexión más común y evita un driver adicional. Cada apertura sin venta queda registrada con usuario y motivo, y requiere permiso.
- **El lector se trata como teclado.** Se detecta por una ráfaga de teclas muy rápida terminada en Enter, así funciona en cualquier pantalla sin configuración.
- **Las básculas de etiqueta se soportan desde el MVP**: el código de barras que imprime la báscula trae el PLU y el peso o precio. Funciona en todas las plataformas sin driver. La báscula conectada por cable queda para la fase 2.
- **El formato de la etiqueta de báscula es un dato de la sucursal** (decidido el 12 dic 2026). Cada marca de báscula y cada comercio lo configuran distinto, así que no va en el código.
  - `ScaleLabelFormat`: prefijo, dígitos del PLU, dígitos del valor y si el valor es peso en gramos (`WEIGHT`) o precio en pesos (`PRICE`). Una sucursal puede tener varios, p. ej. `2` con peso y `28` con precio. Gana el prefijo más largo.
  - La etiqueta es un EAN-13: `[prefijo y relleno][PLU][valor][dígito de control]`. El PLU y el valor van pegados al dígito de control; los dígitos entre el prefijo y el PLU no se leen. Un `CHECK` en la base impide un formato que no quepa en 13 dígitos.
  - Una sucursal sin formatos usa el de por defecto (`DEFAULT_SCALE_LABEL_FORMAT` en `libs/shared/domain`): prefijo 2, PLU de 5 dígitos y peso en gramos de 5 dígitos. Si la sucursal tiene formatos y todos están apagados, la caja no lee etiquetas. Si los borra todos, vuelve al de por defecto.
  - El PLU se registra como un `Barcode` de clase `SCALE_PLU` con el PLU como código. Un PLU suelto no vende nada: solo vale dentro de una etiqueta.
- **Escaneo en la caja: `resolveScan`** (`libs/pos/feature-sale`). Convierte el código en variante y cantidad, solo con la base local (regla 1). La lectura del código (dígito de control GS1, formas de un UPC, etiqueta) es pura y está en `libs/shared/domain`.
  - Primero busca el código registrado. Un UPC-A de 12 dígitos también se busca como EAN-13 con un 0 delante. Un empaque vende su `packQuantity`.
  - Un código registrado gana sobre la lectura como etiqueta: un código interno que empiece por 2 no se confunde con una báscula.
  - Si no está registrado y es un código GS1 con el dígito de control mal, pide escanear de nuevo (`INVALID_CHECK_DIGIT`).
  - Etiqueta de peso: los gramos pasan a kilos (el precio de un pesable es por kilo). Etiqueta de precio: la cantidad es el precio impreso entre el precio por kilo, truncada a 4 decimales, nunca redondeada hacia arriba (decidido el 19 dic 2026). Así el total de la línea nunca supera el precio impreso, que es lo máximo que el cliente debe pagar (Estatuto del Consumidor); puede quedar por debajo en menos de precio × 0,0001 (en un queso de $34.000/kg, menos de $4). Redondear al más cercano cobraba de más: una etiqueta de $2.000 a $3.000/kg daba 0,6667 kg, es decir $2.000,10.
  - **Cambio de sucursal (decidido el 19 dic 2026).** La caja borra los formatos de la sucursal anterior y pide el pull desde 0. Hasta que esa recarga termina no lee etiquetas de báscula (`SCALE_FORMATS_PENDING`, marca `sync_state.scale_formats_pending_since`, migración local 11): sin filas usaría el formato por defecto, y una etiqueta de precio de la sucursal nueva se leería como peso. Los códigos registrados siguen funcionando. Importa si la red se corta en medio de la recarga.
  - Errores, cada uno con su código para i18n: `EMPTY_CODE`, `INVALID_CHECK_DIGIT`, `UNKNOWN_BARCODE`, `UNKNOWN_PLU`, `DUPLICATE_PLU`, `PRODUCT_INACTIVE`, `INVALID_SCALE_VALUE`, `SCALE_FORMATS_PENDING`.
  - `DUPLICATE_PLU`: `1234` y `01234` son códigos distintos con el mismo PLU. Si son de productos distintos, la caja no adivina cuál vender.
  - Pendientes:
    - la pantalla de venta con el lector como teclado;
    - si una etiqueta de precio debe cobrar exactamente el precio impreso (hoy nunca más, a veces unos pesos menos): exige que la línea lleve un precio distinto del de catálogo; que el asesor tributario confirme también la lectura del Estatuto del Consumidor;
    - que app-admin exija un PLU numérico, que quepa en el formato y no se repita.
- **Cola de impresión local** con reintentos. Las comandas se enrutan por estación (cocina, bar) según la categoría del producto. Si una impresora de cocina falla, la comanda sigue visible en la pantalla de cocina.
- **Datáfono en el MVP: no integrado.** El cajero registra el pago con tarjeta y el número de aprobación. La integración con los adquirentes requiere acuerdos comerciales y certificación, así que va en la fase 2.

Antes de cerrar el MVP hay que definir una lista corta de hardware certificado (2 impresoras, 1 cajón, 1 lector, 1 báscula de etiqueta) y probar contra equipos reales.

## 4. DIAN sin internet: la caída de red se trata como contingencia

La caja genera el XML y el CUDE localmente y entrega el tiquete aunque no haya red. La firma, la transmisión a la DIAN y la conservación las hace un proveedor tecnológico habilitado, al que el backend envía cada documento al volver la conexión, dentro del plazo de contingencia. Decisión cerrada el 18 de noviembre de 2026: no seremos proveedor tecnológico, porque exige un patrimonio de 20.000 UVT.

**Marco normativo.** La [Resolución 000165 de 2023](https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0165_2023.htm) creó el documento equivalente electrónico tiquete POS y su anexo técnico 1.0, y hoy está compilada en la Resolución 227 de 2025. Para el POS aplican dos reglas clave:

- Cuando hay inconvenientes tecnológicos para generar y transmitir el documento equivalente electrónico, se puede expedir de forma física (artículo 21).
- Superado el inconveniente, hay 48 horas para transmitir a la DIAN (artículo 37, numeral 2.2).

Además, el cliente siempre puede exigir factura electrónica de venta en lugar del tiquete POS. Por eso la caja debe emitir los dos documentos desde el MVP.

**Flujo de emisión.**

1. La caja cierra la venta y calcula impuestos con `shared/tax`.
2. Arma el documento y calcula el CUDE con `shared/fiscal-co`. El CUDE es un hash de datos de la venta y no necesita el certificado, así que se puede calcular offline.
3. Imprime el tiquete con CUDE y QR. Si está offline, el tiquete se marca como contingencia y se registra el inicio del incidente.
4. Con conexión, el backend envía el documento al proveedor tecnológico por su API. El proveedor firma, transmite a la DIAN y devuelve la respuesta, que se guarda en la base del tenant.
5. Si la DIAN rechaza, el documento queda en una bandeja de errores en appAdmin para corregir y reenviar con nota de ajuste.
6. Un monitor alerta cuando un documento en contingencia está cerca de las 48 horas sin transmitir.

**Por qué un proveedor y no firma propia.** Ser proveedor tecnológico exige patrimonio, ISO 27001 y una habilitación de cinco años (ver anexo). Con un proveedor, nuestra nube no guarda certificados de firma de los comercios, y la conservación legal de los documentos queda a cargo de quien está habilitado para ello. El costo es un cargo por documento y depender de su API.

**Impuestos como datos, no como código.** IVA, impoconsumo, impuestos saludables y retenciones se configuran como tarifas con fecha de vigencia, asignables por producto o categoría. Las tarifas de los impuestos saludables cambian por año; con fechas de vigencia, el cambio de tarifa es una carga de datos y no un despliegue.

**Pendiente de validar con un asesor tributario y con el proveedor.** (a) Si el tiquete impreso en contingencia debe usar una numeración distinta a la electrónica. (b) Qué datos mínimos del comprador exige el tiquete POS electrónico. (c) Si el proveedor acepta documentos con el CUDE ya calculado por la caja; si no lo acepta, el tiquete impreso offline no coincidiría con el que valida la DIAN. Todo el módulo se diseña detrás de un puerto `FiscalGateway`, de modo que cambiar de proveedor no toque la caja.

### Anexo: qué es la habilitación ante la DIAN

La habilitación es el trámite con el que la DIAN autoriza a un comercio a emitir documentos electrónicos con un software determinado. El comercio declara qué software usará, demuestra que produce documentos válidos y solo entonces emite en producción. El tiquete POS electrónico y la factura electrónica se habilitan por separado.

**Modos de operación.** El [portal de la DIAN](https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/?p=333) ofrece tres: software gratuito, software propio y software de proveedor tecnológico. El gratuito no aplica al POS porque, [según Actualícese](https://actualicese.com/elementos-clave-que-debes-conocer-del-nuevo-pos-electronico/), la DIAN no ofrecerá el documento equivalente electrónico en su solución gratuita. Para la DIAN, el software propio incluye tanto el desarrollado como el adquirido ([Concepto 13246 de 2025](https://incp.org.co/wp-content/uploads/2025/09/Concepto-13246-de-2025-DIAN.pdf)).

**Pasos del trámite (los hace cada comercio).**

1. **Certificado digital de firma**, emitido por una entidad autorizada por la ONAC. Se necesita con software propio o con proveedor tecnológico ([DIAN](https://www.dian.gov.co/Prensa/Paginas/NG-3-pasos-para-facturar-electronicamente.aspx)).
2. **Registro y modo de operación** en el portal de la DIAN, indicando el software. Para el POS electrónico es una solicitud distinta a la de factura electrónica ([Bancolombia](https://blog.bancolombia.com/negocios/documentos-equivalentes-electronicos/)).
3. **Set de pruebas**: el software envía un conjunto de documentos al ambiente de pruebas de la DIAN y todos deben validar sin error. Al superarlo, el modo queda "Habilitado". Según un proveedor del sector, para el documento equivalente hay tres meses para completar las pruebas ([Globho](https://globho.com/?p=3391)).
4. **Numeración**: autorización de rangos para el documento equivalente electrónico, distinta de la de factura electrónica. Aquí se pide un prefijo por caja.
5. **Inicio en producción**: el comercio indica en el portal la fecha desde la cual emite.

**Las tres opciones para nuestro SaaS.**

| Modelo                                | Cómo funciona                                                                                | Ventaja                                                 | Costo o riesgo                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Software adquirido por el comercio    | Cada cliente se registra con nuestro software y pasa su propio set de pruebas                | Control total del XML, la firma y la contingencia       | El trámite entra en el onboarding de cada cliente; hay que automatizar el set de pruebas desde appAdmin |
| Ser proveedor tecnológico             | La DIAN nos autoriza mediante resolución motivada; los comercios nos declaran como proveedor | Onboarding más simple y un servicio que se puede cobrar | Habilitación mucho más exigente que la del comercio; requisitos por consultar                           |
| Integrarse con un proveedor existente | El proveedor firma, transmite y conserva; el POS lo llama por API                            | Lo más rápido para el piloto                            | Costo por documento y dependencia de cómo maneja la contingencia                                        |

El puerto `FiscalGateway` aísla al proveedor elegido: si hay que cambiarlo, la caja no se toca. Si se elige un proveedor, hay que confirmar que acepta documentos con el CUDE ya generado por la caja en contingencia; de eso depende que el flujo offline funcione como está diseñado.

**Decisión (18 de noviembre de 2026): integrarse con un proveedor existente.** Cada comercio declara a ese proveedor como modo de operación en el portal de la DIAN. Criterios para elegirlo:

- [ ] Habilitación vigente ante la DIAN, verificable.
- [ ] Soporta tiquete POS electrónico, factura electrónica y sus notas.
- [ ] Acepta documentos con CUDE calculado por nosotros, o tiene un esquema de contingencia offline compatible con el diseño.
- [ ] Con qué secreto se calcula el CUDE del POS (PIN del software o clave técnica del rango) y si nos lo entrega para cada caja (`pruebas-de-concepto/fiscal.md`, hallazgos 1 y 2).
- [ ] API documentada con ambiente de pruebas y avisos de estado (webhooks).
- [ ] Alta de comercios por API: registro, set de pruebas y numeración sin trámite manual por cliente.
- [ ] Quién gestiona el certificado de firma de cada comercio.
- [ ] Precio por documento al volumen de un minimercado (miles de tiquetes al mes por tienda).
- [ ] Disponibilidad comprometida, conservación de documentos y exportación si se cambia de proveedor.

**Candidatos (revisión del 18 de noviembre de 2026).** Todos figuran en el [listado de proveedores tecnológicos autorizados de la DIAN](https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/proveedores-tecnologicos/) (96 empresas, corte aparente del 15 de octubre de 2026) y anuncian tiquete POS electrónico. Ninguno publica cómo maneja documentos con CUDE calculado offline; es la primera pregunta para cada uno.

| Proveedor (razón social)                                                                                                  | API                                                                                     | POS electrónico                                                            | Pruebas                            | Certificado   | Precio publicado                                                          | Por confirmar                                                              |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------- | ------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [Bilidox](https://bilidox.com/) (Grafosoft SAS)                                                                           | REST, JSON, JWT                                                                         | Sí, con notas de ajuste                                                    | Ambiente de pruebas 24/7 sin costo | No indica     | Desde COP 24.000/año por 15 documentos; 100 documentos por COP 60.000/año | Planes de alto volumen, multiempresa, webhooks; ISO 27001:2022 certificada |
| [Habbiles](https://www.habbiles.com/) (Arquitecsoft S.A.S.)                                                               | REST, encabezado por empresa (`x-company-id`), plan multicliente para casas de software | Anunciado; la documentación pública de la API solo muestra factura y notas | Ambiente de pruebas                | No confirmado | Tarifa por documento, sin planes prepagados                               | Endpoint de POS, alta de empresas por API, webhooks                        |
| [The Factory HKA](https://thefactoryhka.com.co/documento-equivalente-electronico/) (The Factory HKA Colombia S.A.S.)      | Integración directa / API B2B; tipo de servicio no indicado                             | Sí, los 12 documentos equivalentes de la Res. 165                          | Por confirmar                      | Incluido      | Solo cotización                                                           | Protocolo (REST o SOAP), contingencia, precio por volumen                  |
| [Dataico](https://actualicese.com/dataico-cumplimiento-a-la-dian-y-revolucion-de-la-gestion-empresarial/) (Dataico S.A.S) | Por confirmar                                                                           | Ofrece POS electrónico propio                                              | Por confirmar                      | Por confirmar | No revisado                                                               | Si expone el POS por API a terceros                                        |

**Descartados para esta decisión.** [MATIAS API](https://matias-api.com/) anuncia POS con contingencia, pero opera como software propio del comercio y aclara que no es proveedor tecnológico. Clarisa publica una [API de documento equivalente POS](https://ayuda.clarisa.co/guia-tecnica-para-consumo-api-documento-equivalente-pos/), pero su nombre no aparece en el listado de la DIAN; hay que confirmar con qué razón social está habilitada antes de considerarla.

**Siguiente paso.** Pedir a Bilidox, Habbiles y The Factory HKA una demo técnica con las preguntas de la lista de criterios, empezando por la contingencia con CUDE propio y el precio para el volumen mensual de tiquetes que tengan las tiendas del piloto.

## 5. Multi-tenant en Neon: un proyecto por cliente y un plano de control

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

**Autenticación de la caja (decidido el 9 dic 2026).** Es la primera entrega del paso 1: la caja como dispositivo, solo en el camino del sync. El login de app-admin y los permisos por rol se describen más abajo.

1. **Emparejamiento.** El comando `npx nx run app-backend:pair-device -- --tenant <slug> --terminal <Terminal.id> --operator <correo>` emite un código de un solo uso.
   - Vale 10 minutos y tiene la forma `XXXX-XXXX` (Crockford base32, 40 bits).
   - Solo lo emite un operador de soporte (`isStaff`) o el dueño activo del comercio, para una terminal activa de un tenant `ACTIVE`.
   - En `DevicePairingCode` solo queda su SHA-256.
   - Solo sirve el último código emitido para cada terminal (decidido el 17 dic 2026): emitir uno vence, en la misma transacción, los que la terminal no ha canjeado. Así un código anterior (mal digitado o repetido) no reemplaza la credencial de una caja recién emparejada. Dos emisiones simultáneas para la misma terminal van en fila: la transacción toma antes un bloqueo por terminal (`pg_advisory_xact_lock`).
   - Dos canjes simultáneos de la misma terminal nunca se pisan. Sin registro, se crea con `create`, no con `upsert`: si otro canje se confirmó antes, la llave única lo rechaza. Con registro (caja revocada que vuelve, o `--replace`), se actualiza solo si la credencial y la revocación siguen como se leyeron. En los dos casos el perdedor recibe `ALREADY_PAIRED` y su código no se gasta.
   - Si la terminal ya tiene una caja, el comando exige `--replace`. Al canjear el código nuevo, la credencial anterior deja de servir.
   - `--replace` es solo para una caja que perdió su credencial y conserva su base local. Una caja que perdió su base se enrola como terminal nueva (§2): con el mismo `terminalId` reiniciaría `local_seq` y los consecutivos.
   - Esa regla se hace cumplir (decidido el 11 dic 2026): un código de `--replace` solo se canjea si la caja presenta la terminal de su base local (`terminal_config`). Sin base local, el código se rechaza sin gastarlo y la caja original conserva su credencial.
   - Además, la base local no puede ir atrás de lo que el servidor ya recibió (decidido el 14 dic 2026). Al emparejar con `terminalId`, la caja envía `lastLocalSeq`, su último `local_seq`, leído de `sqlite_sequence`. El servidor lo compara con el mayor `ProcessedEvent.localSeq` de esa terminal. Si va atrás, es una copia vieja o un disco clonado: reusaría `local_seq` y consecutivos DIAN ya impresos (regla 6). Se rechaza con `LOCAL_DATA_STALE`, sin gastar el código, y la caja muestra «Esta caja tiene una copia vieja de sus datos…». Soporte la enrola como terminal nueva.
     - Comparar `local_seq` basta: cada venta toma su consecutivo y escribe su evento en la misma transacción (regla 4).
     - No detecta ventas que la caja original nunca envió, ni un cliente modificado que declare otro número. Protege contra errores de operación, no contra un cliente malicioso.
     - Una caja de una versión anterior no envía `lastLocalSeq`: pasa sin esa verificación y queda un aviso en el log (regla 12). Cuando todas lo envíen, se vuelve obligatorio (contract).
     - El servidor cuenta lo que tiene en `ProcessedEvent` y en `SyncConflict` de esa terminal, salvo los `TERMINAL_MISMATCH`: guardan la terminal que declaró otra caja.
     - La caja solo envía `lastLocalSeq` si el servidor anuncia `pairingLastLocalSeq` (§2, «Capacidades del servidor»). Contra un backend anterior se empareja sin esa verificación.
     - Límites conocidos:
       - Verificar y canjear no es atómico: van en dos bases. Un clon con el mismo `local_seq` que la caja original, durante un `--replace` con la original aún activa, podría pasar. Requiere un error de operación; se acepta.
   - **Base restaurada sin emparejar de nuevo (decidido el 14 dic 2026).** Si se restaura una copia vieja sobre la caja, la credencial sigue sirviendo y la verificación del emparejamiento no corre. Por eso `syncPush` y `syncPull` devuelven `lastReceivedSeq`, el mayor `localSeq` recibido de la terminal (mismo cálculo, `TerminalProgress`).
     - Tras cada respuesta, en la misma transacción, la caja compara su último `local_seq` (`sqlite_sequence`). Una caja legítima nunca va atrás: el servidor solo conoce lo que ella asignó.
     - Segunda señal: un `CONFLICT` con `LOCAL_SEQ_REUSED` sobre un evento propio. Otro evento ya usó ese `local_seq`; un reenvío legítimo trae el mismo `eventId` y no llega a ese caso. Aunque otro envío del mismo evento lo registre entre las dos lecturas de `identity()`, el servidor compara el `eventId` de lo encontrado por `localSeq` y responde el estado guardado, no un conflicto (revisión del PR #30). Si otro evento ocupa el `localSeq` mientras se aplica, el reintento vuelve a mirar la identidad y responde `LOCAL_SEQ_REUSED` en ese mismo envío. Cubre la copia que vendió sin red más allá del hueco (ya no va atrás) y marca las dos copias si hay dos activas con la misma terminal.
     - Si va atrás, guarda la marca en `sync_state` (`stale_since` con la hora del servidor, `stale_local_seq`, `stale_server_seq`; migración local 8). La marca sobrevive a reinicios y nunca se borra sola.
     - **La venta se bloquea** (`completeSale` responde `STALE_LOCAL_DATA`, como con el reloj): cada venta repetiría un consecutivo DIAN ya impreso. El estado muestra `stale-local-data`, el problema más grave, con el aviso «Esta caja tiene datos restaurados de una copia vieja…».
     - El sync sigue enviando: lo vendido después de restaurar son ventas reales y cobradas. El servidor manda los `local_seq` repetidos a revisión (`SyncConflict`, `LOCAL_SEQ_REUSED`).
     - Salida: soporte enrola la caja como terminal nueva, con base nueva y su propio rango. Antes de borrar la base marcada, no deben quedar eventos `PENDING` o `SENT` por enviar: las ventas hechas tras restaurar llegan al servidor. Lo repetido queda en `SyncConflict` para revisión; en la caja esas filas quedan con `needs_review = 1` y no impiden borrarla.
     - **Desbloqueo por soporte (aprobado el 21 dic 2026; por implementar).** Hoy un falso positivo (p. ej. una carrera del servidor como la corregida en la revisión del PR #30) deja la caja sin vender hasta enrolarla como terminal nueva. La marca no se puede quitar sola: una copia de verdad que vendió más allá del hueco tampoco va atrás. Hace falta una decisión humana:
       - **Comando** `app-backend:clear-stale-base --tenant --terminal --operator --reason`, solo para soporte interno (`isStaff`), como `set-tenant-status`. Antes de usarlo, soporte revisa los `SyncConflict` de la terminal y confirma que no hay otra caja activa con la misma terminal (equipo original retirado o copia destruida).
       - **Dónde queda:** columnas aditivas en `DeviceRegistration` del plano de control (`staleClearedAt`, `staleClearedBy`, `staleClearReason`; expand, regla 12). Así no hace falta migrar cientos de bases de clientes, y `DeviceAccessGate` ya lee ese registro en cada sync.
       - **Cómo llega a la caja:** `syncPush` y `syncPull` devuelven `staleClearedAt`. La caja lo pide solo si `syncServerInfo` anuncia la capacidad `staleBaseClearance` (§2).
       - **Qué hace la caja**, en la misma transacción que procesa la respuesta:
         - Borra la marca solo si `stale_since` es anterior a `staleClearedAt` (las dos son horas del servidor) y si en esa misma respuesta ya no va atrás de `lastReceivedSeq`. Una copia que sigue atrás se vuelve a marcar enseguida; una detección posterior al desbloqueo no se borra.
         - Devuelve a `PENDING` las filas en revisión por `LOCAL_SEQ_REUSED`. Al reenviarlas, el servidor responde lo guardado si eran el mismo evento, o las vuelve a mandar a conflicto, y la caja se marca de nuevo.
       - **Límite:** si soporte desbloquea una copia de verdad mientras el equipo original sigue vendiendo, las dos repiten consecutivos (regla 6). Por eso el comando exige un motivo y queda registrado quién lo usó.
     - Si falla el cálculo de `lastReceivedSeq`, el servidor responde `null` y la caja no marca nada: el lote ya aplicado no se tumba.
     - El máximo se consulta en cada sync de cada caja: `ProcessedEvent` lo resuelve con su único `(terminalId, localSeq)` y `SyncConflict` con el índice `SyncConflict_terminalId_localSeq_idx` (migración `20261214210000_sync_conflict_terminal_index`).
     - Un evento que declara otra terminal que el lote (`TERMINAL_MISMATCH`) nunca deja un `ProcessedEvent` a nombre de esa terminal, aunque falle guardar el conflicto: contaría como su progreso y bloquearía su venta.
     - Límite: solo se detecta con red. Lo vendido sin red antes de detectarlo ya salió con números repetidos.
     - La caja solo pide `lastReceivedSeq` si el servidor anuncia esa capacidad (§2, «Capacidades del servidor»). Contra un backend anterior sigue sincronizando y solo detecta la base restaurada por `LOCAL_SEQ_REUSED`.
2. **Canje (`pairDevice`).** La caja recibe `deviceId` (el mismo `Terminal.id`), `tenantId` y un secreto aleatorio de 32 bytes, que se entrega una sola vez.
   - El canje es atómico: de dos canjes simultáneos, uno gana.
   - `pairDevice` lee la terminal de la base local (`terminal_config`), nunca de quien lo llama. Si la caja ya tiene terminal, manda su `terminalId`. Un código emitido para otra terminal se rechaza sin gastarlo, así que un `--replace` mal dirigido no le quita la credencial a otra caja.
   - `DeviceRegistration.credentialHash` guarda solo el SHA-256 del secreto. Con 256 bits de entropía no hace falta un hash lento.
   - La caja guarda la credencial cifrada detrás del puerto `DeviceCredentialStore` (`libs/pos/sync`). En escritorio usa Electron `safeStorage` (`apps/app-pos-desktop/src/sync`); en Android, el Keystore (`capacitor-secure-storage-plugin`, `libs/pos/mobile-runtime`).
3. **Token (`deviceToken`).** Con red, la caja cambia el secreto por un JWT de 15 minutos, firmado con Ed25519 (`jose`, `alg: EdDSA`).
   - Lleva `tenantId`, `deviceId` (también en `sub`) y `use: device`, que lo distingue de los tokens de usuario.
   - Las llaves vienen del secret manager (`ACCESS_TOKEN_KEYS` y `ACCESS_TOKEN_ACTIVE_KEY`). La activa firma y todas verifican por `kid`, para rotar sin cortar el servicio.
   - `DeviceSession` guarda el token solo en memoria y lo renueva cuando le falta menos de un minuto.
   - Un dispositivo revocado, reemplazado o de un tenant `CANCELLED` o `PROVISIONING` no recibe token. El sync deja de atenderlo en menos de 30 s (punto 7), sin esperar a que venza el que tiene.
   - Un tenant `SUSPENDED` sí recibe token. Su bloqueo con aviso lo aplica el sync (punto 7).
4. **Guard.** `AccessTokenGuard` es global y vive en `libs/backend/tenancy`. Acepta el token de una caja o el de una persona de app-admin (ver abajo). Pone `tenantId` en nestjs-cls, y además `deviceId` o `userId` y `platformUserId`.
   - Todo exige token salvo lo marcado con `@Public()`: `syncServerInfo` (el reloj se mide aunque la caja no esté emparejada), `pairDevice`, `deviceToken` y `/api/auth/*`.
   - `pairDevice` y `deviceToken` tienen límite de intentos por IP: 10 y 60 por minuto (`TOO_MANY_REQUESTS`). Las cajas de una tienda comparten IP.
   - `syncPush` rechaza con `FORBIDDEN` un lote cuyo `terminalId` no sea el `deviceId` del token.
5. **Venta.** La venta nunca pide token ni red (regla 1). El cajero entra con su PIN local (`User.pinHash`; ver «Usuarios con PIN en la caja»).
   - Si el token falta o el servidor lo rechaza, los eventos quedan en el outbox y se reenvían. Es un error de tipo `auth`: no marca la caja offline.
   - Si el servidor rechaza el secreto (`DEVICE_AUTH_FAILED`), hay que emparejar la caja de nuevo, sin perder nada del outbox. La credencial no se borra: queda como respaldo (decidido el 16 dic 2026).
     - **Por qué.** Un backend mal configurado (otro plano de control, una copia vieja de `DeviceRegistration`, un `revokedAt` puesto por error) rechazaría a todas las cajas a la vez. Si cada una borrara su secreto, al corregir el servidor habría que emparejar a mano cientos de cajas.
     - `DeviceCredentialStore` tiene dos espacios: la activa y la rechazada. `reject()` aparta la activa; `save()` (emparejar de nuevo) guarda la nueva y luego descarta la rechazada. Cada almacén corre sus operaciones de a una, y apartar y restaurar solo actúan si el secreto sigue siendo el esperado: un emparejamiento simultáneo nunca pierde su credencial ni queda pisado por la vieja. Las dos van con el mismo cifrado (regla 13): en escritorio, `device.cred` y `device.cred.rejected` con `safeStorage`; en Android, dos claves del Keystore.
     - Sin credencial activa, `SyncRunner` prueba `deviceToken` con la rechazada cada 5 minutos durante la primera hora y luego cada 30 minutos, sin límite; al arrancar, enseguida. Solo si hay red y si es de la terminal de la base local (`terminal_config`). Sin base enrolada no se prueba: una caja que perdió su base se enrola como terminal nueva (§2). Si el servidor la acepta, vuelve a ser la activa y el outbox sale solo.
     - El servidor no cambia: sigue respondiendo un solo `DEVICE_AUTH_FAILED`. Distinguir revocada de desconocida revelaría si el dispositivo existe, y un backend mal configurado tampoco sabría cuál dar.
     - Una caja revocada de verdad sigue preguntando cada 30 minutos y siempre recibe un no. Rehabilitarla o un `--replace` cambian el hash en el servidor, así que el secreto viejo ya no vuelve a servir.
     - El caché del sync no guarda el estado de revocada (punto 7): una caja que el servidor vuelve a aceptar, o que se empareja de nuevo, sincroniza en el ciclo siguiente.
   - **Ventas idempotentes (decidido el 16 dic 2026).** Si la pantalla pierde la respuesta después del COMMIT (WebView recargado, ventana reiniciada, app cerrada por Android), un reintento no puede crear otra venta con otro consecutivo DIAN: las ventas no se borran (regla 2).
     - Quien cobra genera el `saleId` (UUIDv7, regla 3) **antes** de cobrar y lo pasa a `completeSale` (`libs/pos/feature-sale`). Un id que no sea UUIDv7 se rechaza con `INVALID_INPUT`.
     - `completeSale` busca primero ese `saleId`, antes de los chequeos de reloj, base vieja y permisos: una venta que ya existe es un hecho.
       - Si existe con el mismo pedido (cajero, líneas por variante y cantidad decimal en el mismo orden, medio de pago y valor recibido), la devuelve con `replayed: true` sin consumir consecutivo ni escribir evento.
       - Si existe con otro pedido, falla con `SALE_ID_CONFLICT` y no escribe nada.
     - `findCompletedSale(db, saleId)` consulta, sin escribir, si un cobro se confirmó. No hay migración: la comparación usa `sale`, `sale_line` y `sale_payment`.
     - **Contrato de la pantalla de venta** (aún no existe; vale para escritorio y Android):
       - Antes de llamar a `completeSale`, guarda el cobro en curso (su `saleId`) en `localStorage`, que sobrevive a una recarga y a un reinicio.
       - Al arrancar, si hay un cobro en curso, consulta `findCompletedSale`: si existe, muestra la venta confirmada con su número, total y cambio; si no, el cobro no ocurrió y se reintenta con el mismo `saleId`.
       - Al mostrar el resultado, borra el cobro en curso.
       - Con `replayed: true` muestra el total y el cambio que devuelve `completeSale`, nunca los de su carrito: entre los dos intentos pudo llegar un precio nuevo.
       - `SALE_ID_CONFLICT` significa que la venta original existe con otro contenido (p. ej. el carrito se editó después de cobrar). La pantalla la muestra con `findCompletedSale` y nunca genera otro `saleId` por su cuenta: lo que falte se cobra como venta nueva solo si el cajero lo decide.
       - Si la caja está bloqueada por base vieja (`STALE_LOCAL_DATA`) y `findCompletedSale` no encuentra el cobro en curso, el resultado es **desconocido**, no «no ocurrió»: la venta pudo quedar en la base que se perdió y ya estar en el servidor. La pantalla pide consultar a soporte antes de cobrar en otra caja.
       - El puente de venta (IPC en Electron, `window` en Android), cuando exista, lleva el `saleId`.
     - Pendiente para la fase de hardware y fiscal: si una venta `replayed` reimprime el tiquete y cómo se marca la copia.

6. **Sync en la caja de escritorio (decidido el 11 dic 2026).** El proceso principal de Electron abre la base local cifrada y corre `SyncRunner` (`libs/pos/sync`) en segundo plano. Cada 15 s mide el reloj y, si la caja está emparejada, vacía el outbox y pide los cambios de `syncPull`. El primer pull enrola la caja; vende cuando termina la primera descarga completa (§2). Nunca bloquea una venta.
   - La dirección del servidor sale de `POS_BACKEND_URL` en desarrollo. La caja instalada solo lee `backend.json` (`{ "graphqlUrl": "…" }`) en su carpeta de datos, así que una variable de entorno no puede redirigirla. Solo HTTPS, salvo `localhost`.
   - Sin emparejar, la caja igual mide el reloj, porque la venta lo exige. Si está enrolada y terminó su primera descarga, puede vender, y sus eventos esperan en el outbox.
   - **Credencial ilegible (decidido el 17 dic 2026).** Si el archivo de la credencial existe pero no se puede leer (el sistema cambió su llave de cifrado, archivo dañado, un error de disco que no es «no existe»), la caja la trata como una credencial perdida: el estado muestra `credential-unreadable` («Este equipo no puede leer la credencial de la caja. Llame a soporte…»), que no culpa al servidor, y no se marca sin red. Si el sistema rotó su llave y no se puede reescribir el archivo, la credencial descifrada sirve igual: no es ilegible. Un fallo pasajero al leerla se reintenta en el ciclo normal (15 s). No se borra el archivo ni se prueba la credencial rechazada: emparejar de nuevo (con `--replace`, porque la caja conserva su base) la reemplaza. Mientras tanto la caja sigue vendiendo y guardando en el outbox (regla 1). Lo resuelve `readCredential` (`libs/pos/sync`), que usan el ciclo, `status()` y el token (`CREDENTIAL_UNREADABLE`).
   - La interfaz ve el estado por el puente IPC `mtPosSync`: `status()` y `pair(código)`, con el mismo control de remitente que el hardware. El estado trae emparejada o no, terminal, pendientes, última sync y un problema (la lista y su orden de gravedad están en `SyncProblem`, `libs/pos/sync/src/lib/sync-bridge.ts`): `stale-local-data`, `not-paired`, `pairing-required`, `credential-unreadable`, `suspended`, `auth`, `offline`, `server`, `not-configured` o `local-db`. No cruzan secretos, tokens ni la dirección del servidor.
   - Un rechazo de identidad espera 5 minutos antes de reintentar. Con `DEVICE_AUTH_FAILED` el estado pide emparejar de nuevo, la caja sigue vendiendo y el ciclo sigue al ritmo normal: sin credencial solo mide el reloj y prueba la rechazada con su propio calendario (punto 5).
   - app-pos muestra un aviso con el problema, o «descargando sus datos» mientras la caja emparejada no termina su primera descarga completa (`ready`). Una caja que nunca se emparejó abre la pantalla `/emparejar`, que pide el código `XXXX-XXXX`.
   - Al cerrar la app se espera el ciclo en curso antes de cerrar la base local.
   - **Caja Android (decidido el 15 dic 2026).** Mismo `SyncRunner` y mismo puente `mtPosSync`. En Android no hay proceso principal: `libs/pos/mobile-runtime` arranca en el WebView antes de Angular, abre la base y deja el puente en `window`. Angular sigue viendo solo el puente.
     - La configuración `mobile` de app-pos reemplaza `platform-init.ts` por ese arranque (`fileReplacements`). El build web y Electron no lo cargan.
     - Base: `@capacitor-community/sqlite` con SQLCipher. Todas las sentencias pasan por `query` del plugin, dentro de su transacción. `run` y `execute` reescriben el SQL (emulan `RETURNING`, que da el consecutivo DIAN) y abren su propia transacción. La frase de paso se genera en la caja y el plugin la guarda con una llave del Keystore. Si la base existe y la frase de paso no, no se crea otra (estado `local-db`).
     - Credencial en el Keystore (`capacitor-secure-storage-plugin`). Red con `CapacitorHttp`: la petición la hace Android, el servidor no abre CORS y el `fetch` del WebView queda para los archivos de la app.
     - La URL del servidor va fija en cada build. Solo HTTPS; el APK de depuración permite HTTP solo hacia `localhost`, que llega al equipo con `adb reverse`. La de producción está pendiente.
     - La app no se respalda ni se transfiere (`allowBackup="false"`): las llaves del Keystore no viajan, y una copia vieja de la base repetiría consecutivos.
     - **Conexión tras un COMMIT fallido (decidido el 16 dic 2026).** El plugin cierra la transacción en un `finally` del COMMIT. Android la saca de su pila aunque el COMMIT falle, pero SQLite puede dejarla abierta (con una llave foránea diferida, por ejemplo). Desde ahí cada venta fallaría hasta reiniciar la app (regla 1).
       - Tras un COMMIT fallido, el siguiente BEGIN pregunta al plugin si la transacción sigue abierta (`isTransactionActive`). Si sigue, si no se puede saber o si el ROLLBACK también falló, cierra y reabre la conexión antes de empezar (`capacitor-sqlite-driver.ts`, con `reopen` de `open-mobile-database.ts`: misma frase de paso, llave verificada y PRAGMA).
       - Esa pregunta no basta, porque el plugin responde según la pila de Android. Además, si el BEGIN falla, se reabre la conexión y se intenta una vez más.
       - Los datos no cambian: al cerrar la conexión, SQLite deshace lo que no se confirmó, incluido el `local_seq` del outbox. Si reabrir falla, la venta falla con ese error y la siguiente lo intenta de nuevo.
       - Se prueba con conexiones falsas que imitan al plugin y, en el emulador, con un COMMIT rechazado de verdad por una llave foránea diferida (`failAtCommit`). El disco lleno no se provoca en la prueba: falla por el mismo camino.
     - Límites: el ciclo corre con la app en primer plano. `minifyEnabled` sigue apagado hasta probar R8 con los plugins.
     - Pendientes de la revisión del 15 dic 2026:
       - ~~Si el COMMIT falla en Android (disco lleno), el plugin puede dejar la conexión con la transacción a medias y cada venta siguiente fallaría hasta reiniciar la app.~~ Resuelto el 16 dic 2026 (arriba, «Conexión tras un COMMIT fallido»).
       - ~~Doble cobro si el WebView se recarga entre el COMMIT y la respuesta.~~ Resuelto el 16 dic 2026 con las ventas idempotentes (punto 5).
       - Medir en un equipo de gama baja cuánto tarda aplicar una página de `syncPull`: cada sentencia cruza el puente de Capacitor y la transacción tiene 10 s. Mitigado el 22 dic 2026 (revisión del PR #34):
         - Android pide páginas de 100 filas (`MOBILE_PULL_PAGE_SIZE`, opción `pullPageSize` de `SyncRunner`); escritorio sigue con las 500 del servidor.
         - Las transacciones del ciclo de sync van con `{ background: true }`. Si una vence, ya no se rechazan las encoladas durante ella: un cobro que esperaba detrás de una página lenta corre. Sin rastreador (Android), solo una transacción que no es del sync puede haber sido la externa de una anidada.
         - Falta medirlo en el equipo: si 100 filas tampoco caben en 10 s, bajar el tamaño o separar el tiempo máximo del sync.
       - Promesas sin `await` dentro de `transaction()`: `@typescript-eslint/no-floating-promises` y `no-misused-promises` activas en `libs/pos/*` desde el 22 dic 2026 (`posAsyncSafetyConfig`).
       - Android usa el journal por defecto (sin WAL), con una sola conexión.

7. **Revocar una caja y suspender un comercio (decidido el 14 dic 2026).**
   - `npx nx run app-backend:revoke-device -- --tenant <slug> --terminal <Terminal.id> --operator <correo> [--reason "<texto>"]` revoca una caja.
     - Lo usa soporte (`isStaff`) o el dueño activo, con el comercio en cualquier estado: una caja robada se revoca aunque el comercio esté suspendido.
     - Es idempotente. Guarda `revokedAt`, `revokedBy` y `revokeReason` en `DeviceRegistration`, y anula los códigos de emparejamiento que la terminal no ha canjeado.
     - Para rehabilitarla se empareja de nuevo, sin `--replace`. Una terminal que ya tuvo caja solo se canjea desde una caja que presente su base local (`terminal_config`), igual que `--replace`. Sin ella reiniciaría `local_seq` y los consecutivos (reglas 3 y 6), así que se enrola como terminal nueva.
   - `npx nx run app-backend:set-tenant-status -- --tenant <slug> --status SUSPENDED|ACTIVE --operator <correo> --reason "<texto>"` suspende o reactiva un comercio.
     - Solo lo usa soporte: suspender es una decisión de cobro, no del dueño.
     - Solo pasa entre `ACTIVE` y `SUSPENDED`; si ya está en ese estado, no hace nada.
     - Cada cambio queda en `TenantStatusChange` con su motivo y quién lo hizo. El cambio no pisa otro hecho al mismo tiempo.
   - `syncPush` y `syncPull` consultan `DeviceAccessGate` (`libs/backend/tenancy`). Guarda el estado de la caja y de su tenant 30 s por caja, para no ir al plano de control en cada ciclo. El de revocada no se guarda: si no, una caja emparejada de nuevo dentro de esos 30 s recibiría `UNAUTHENTICATED` con su token nuevo y esperaría 5 minutos. Una caja revocada deja de consultar en cuanto se le niega el secreto, así que no cuesta. Los canjes rechazados quedan en el log del servidor con el motivo y qué debe hacer soporte; a la caja solo le llega `PAIRING_CODE_INVALID`.
     - **Caja revocada**, sin registro, de otro tenant o de un tenant sin acceso: responde `UNAUTHENTICATED`, como a un token vencido. La caja pide otro, el servidor le niega el secreto (`DEVICE_AUTH_FAILED`) y la caja pide emparejarse de nuevo. Conserva el outbox y aparta la credencial como respaldo (punto 5). Si se reinicia antes de emparejarla, sigue pidiendo «emparejar de nuevo» y no «emparejar»: una caja enrolada sin credencial la perdió, y debe volver con su base, no como terminal nueva.
     - **Comercio suspendido:** responde `TENANT_SUSPENDED`. La caja conserva su credencial y su token, sigue vendiendo y muestra el aviso «El comercio está suspendido. La caja sigue vendiendo…» (problema `suspended`). Reintenta cada 5 minutos: al reactivarlo, vacía el outbox sola.
     - En ambos casos el servidor no recibe ni entrega nada.
   - **Riesgo anotado (pendiente con el asesor tributario):** con el comercio suspendido, el push se bloquea completo. Cuando exista el módulo fiscal, los documentos electrónicos de un comercio suspendido no llegarían a la DIAN dentro del plazo, y la sanción sería del comercio. Hay que decidir si los documentos fiscales pasan aunque el comercio esté suspendido.

Al cliente solo le llega un código (`UNAUTHENTICATED`, `DEVICE_AUTH_FAILED`, `PAIRING_CODE_INVALID`, `LOCAL_DATA_STALE`, `FORBIDDEN`, `TENANT_SUSPENDED`). El motivo queda en el log del servidor, sin secretos ni tokens.

Pendientes de esta entrega:

- Un token emitido a una caja antes de reemplazarla con `--replace` sigue sirviendo hasta que vence (15 min). En la práctica no pasa: esa caja perdió su credencial.
- Ya llega por `syncPull` lo que hacía falta para vender de verdad: impuestos (12 dic 2026, salvo los saludables), códigos de barras, y usuarios con PIN y roles (14 dic 2026).
- Compactar la bitácora ya existe (17 dic 2026, `compact-change-log`). Falta programarla, podar las filas de borrado y la recarga completa cuando la caja quedó por debajo de lo podado.

**Login de app-admin (decidido el 11 dic 2026).** Segunda entrega del paso 1: las personas entran a app-admin con correo y contraseña. Los permisos por rol son la tercera (abajo).

1. **Invitación.** No hay registro abierto. El comando `npx nx run app-backend:invite-user -- --tenant <slug> --email <correo> --name "<nombre>" --operator <correo> [--role admin|supervisor|cajero] [--owner]` invita a una persona.
   - Lo usa un operador de soporte (`isStaff`) o el dueño activo del comercio, para un tenant `ACTIVE`.
   - En la base del tenant crea o reutiliza el `User` (por correo) y le da el rol de sistema pedido (`admin` por defecto) en todas las sucursales. Los roles se suman: invitar de nuevo con otro rol no quita el anterior. El dueño (`--owner`) tiene que ser `admin`.
   - Si el comercio ya tiene un rol propio (`isSystem` falso) con el nombre del rol de sistema, se rechaza con `ROLE_CONFLICT` antes de escribir nada: sus reglas podrían dar más permisos que las del rol de sistema (decidido el 18 dic 2026).
   - Pendiente, para cuando exista el editor de roles: si un cambio en `SYSTEM_ROLES` debe llegar a los roles de sistema de los comercios existentes. Hoy no llega: `invite-user` solo crea el rol si falta.
   - En el plano de control crea el `PlatformUser`, sin contraseña utilizable (`!`), y la `TenantMembership`. `--owner` la marca como dueña; invitar sin `--owner` no le quita esa marca.
   - Si la persona aún no tiene contraseña, imprime un enlace de activación de un solo uso, válido 24 horas: `${ADMIN_BASE_URL}/activar#<token>`. El token va en el fragmento: el navegador no lo manda al servidor ni en `Referer`. En `UserActivation` solo queda su SHA-256.
   - Es idempotente: repetirlo no duplica nada y emite un enlace nuevo. Activar con uno gasta los demás.
2. **Activación (`POST /api/auth/activate`).** La persona elige su contraseña: entre 10 y 128 caracteres, sin reglas de composición (NIST SP 800-63B). Activar cierra las sesiones abiertas.
3. **Contraseñas.** scrypt de `node:crypto`, sin dependencias: N = 2^17, r = 8, p = 1, sal de 16 bytes (parámetros de OWASP). Los parámetros quedan en el hash; si se suben, el hash viejo se rehace en el siguiente ingreso. Un correo sin cuenta, una contraseña errada y una cuenta sin activar responden igual (`INVALID_CREDENTIALS`) y tardan lo mismo: sin un hash utilizable, `verifyPassword` calcula scrypt igual contra un hash de relleno (corregido el 17 dic 2026; antes, la cuenta sin activar respondía al instante y delataba las invitaciones pendientes).
4. **Ingreso (`POST /api/auth/login`).** Con un solo comercio, la persona entra directo. Con varios, la respuesta es `choose-tenant` con la lista, y `POST /api/auth/select-tenant` elige uno (también sirve para cambiar de comercio sin volver a ingresar). Se entra a comercios `ACTIVE` y `SUSPENDED` (con aviso); a los demás, no.
5. **Token de acceso.** JWT de 15 minutos con la misma llave que el de la caja (`AccessTokenSigner`), pero con `use: user` y audiencia `mt-pos:admin`. Lleva `tenantId`, `userId` (`User.id` en el tenant) y `sub` (`PlatformUser.id`). app-admin lo guarda solo en memoria y lo manda como `Authorization: Bearer`. Un token de persona no sirve para `syncPush` (`FORBIDDEN`), ni uno de caja para app-admin.
6. **Refresh token.** 32 bytes opacos en una cookie `mtpos_refresh` `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/auth`. En `RefreshToken` solo queda su SHA-256.
   - Con «Mantener la sesión iniciada», dura 30 días renovables con el uso. Sin ella, es cookie de sesión y el servidor la limita a 12 horas desde el ingreso.
   - Rota en cada uso (`POST /api/auth/refresh`). Los tokens de un ingreso forman una familia. Si llega uno ya rotado cuyo sucesor ya se usó (copia robada), se revoca toda la familia y hay que ingresar de nuevo.
   - Excepción: dos pestañas que refrescan a la vez. Si el token viejo llega menos de 15 s después de rotado, se rechaza sin revocar; la pestaña reintenta con la cookie nueva.
   - Respuesta perdida (decidido el 17 dic 2026). Si la respuesta con la cookie nueva no llega, el navegador vuelve con el token viejo. Si nadie ha usado su sucesor, no se revoca: el sucesor se anula (revocado, sin sucesor) y se emite otro desde el viejo, con el comercio y el vencimiento del sucesor. Antes, una red que se corta cerraba la sesión como si hubieran robado el token.
   - Un robo se sigue detectando, un paso después: si una copia del token viejo se adelanta al dueño, el dueño presenta luego su sucesor anulado y se revoca la familia. Mientras tanto, la copia tiene a lo sumo un token de acceso de 15 minutos. Recuperar y rotar el mismo sucesor a la vez no se pisa: gana uno (`reissueRefreshToken` y `rotateRefreshToken` toman la misma fila).
   - `POST /api/auth/logout` revoca la familia y borra la cookie.
7. **Defensas.** Límite de intentos por IP con `@nestjs/throttler`: 10 por minuto para ingresar y activar, 60 para refrescar. Las rutas de `/api/auth` solo aceptan `application/json`, que un formulario de otro sitio no puede enviar sin preflight de CORS. CORS solo para `ADMIN_ORIGINS`, con credenciales. `TRUST_PROXY_HOPS` dice cuántos proxies de confianza hay delante, para que el límite use la IP real.
8. **app-admin.** `AuthService` recupera la sesión con la cookie al abrir, refresca un minuto antes de que venza el token y es la sesión del header. `authGuard` protege el layout; `/ingresar`, `/ingresar/comercio` y `/activar` son públicas. Un interceptor pone el token en `/api/*` y, ante un 401, refresca una vez y repite. En desarrollo, el proxy de Angular manda `/api` a app-backend: mismo origen, sin CORS.

Al navegador solo le llega `{ code }` (`INVALID_CREDENTIALS`, `NO_TENANT_ACCESS`, `INVALID_SESSION`, `ACTIVATION_INVALID`, `WEAK_PASSWORD`, `TOO_MANY_REQUESTS`). El motivo queda en el log del servidor, sin contraseñas ni tokens.

Pendientes de esta entrega:

- Recuperar la contraseña por correo (hoy: `invite-user` de nuevo no sirve si ya tiene contraseña; soporte la reinicia). Requiere un proveedor de correo.
- Límite de intentos por correo, además de por IP, y contadores compartidos entre réplicas (hoy viven en memoria de cada réplica).
- MFA (`PlatformUser.mfaSecret` ya existe).
- Pantalla para invitar personas desde app-admin, encima de la misma lógica de `invite-user`.

**Permisos por rol (decidido el 11 dic 2026).** Tercera entrega del paso 1. CASL con las reglas como datos en `Role.rules`.

1. **`libs/shared/authz`** (agnóstica: backend, app-admin y, más adelante, la caja sin red). Define las acciones (CRUD más `void`, `refund`, `discount`, `open`, `close`), los temas (nombres de modelos del tenant, más `Report` y `all`) y los roles de sistema del MVP (§7):

   | Rol          | Permisos                                                                                                                                   |
   | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
   | `admin`      | Todo (`manage all`)                                                                                                                        |
   | `supervisor` | Vender, anular, devolver y dar descuentos; abrir y cerrar caja; entradas y salidas de efectivo; ajustar inventario; ver reportes; clientes |
   | `cajero`     | Vender, y abrir, cerrar y mover efectivo solo en su propio turno (`cashierId`, `openedBy`, `userId` = él); ver productos; clientes         |
   - Las condiciones son solo igualdades simples, con el marcador `${user.id}`. Se leen igual con el intérprete de CASL (navegador, caja) y con `@casl/prisma` (backend).
   - `parseRules` valida el JSON de `Role.rules`: una regla con acciones, temas, campos u operadores desconocidos falla entera, y el rol se ignora con aviso. Mejor un permiso de menos que uno de más.

2. **Backend (`libs/backend/authz`).** `AbilityService` arma la habilidad de la persona del token con sus roles vigentes en la base del tenant. Usuario inactivo o borrado: sin habilidad.
   - Las reglas se guardan en caché 30 s por usuario: un cambio de rol se nota a más tardar en ese tiempo, sin esperar a que venza el token.
   - `@CheckAbility(acción, tema)` protege una operación: comprueba el tipo y responde `FORBIDDEN`. Las filas se filtran en la consulta con `accessibleBy` de `@casl/prisma/runtime` (el cliente del tenant no está en `@prisma/client`).
   - Un token de caja no tiene persona: `FORBIDDEN` en todo lo protegido. El sync ya está limitado a su terminal.
   - MVP: una sucursal. Los roles con `branchId` se suman sin distinguir sucursal.
3. **Consultas.** `me` entrega las reglas de la persona, ya con su id. `roles` (solo quien puede leer `Role`) es la primera operación protegida.
4. **app-admin.** `PermissionsService` carga `me` con cada token nuevo y expone `can()`, que se puede leer como signal. Si `me` falla (sin red, error del servidor o `errors` de GraphQL, que llegan con HTTP 200), reintenta a los 2, 5 y 15 s, y cada `ready()` de un guard vuelve a preguntar: una falla pasajera no deja el menú vacío hasta el próximo token (corregido el 18 dic 2026). Reglas que no se entienden no se reintentan. El menú oculta opciones con `visible` y las rutas se protegen con `requirePermission`. Ocultar no protege: decide el servidor.

Pendientes: permisos de cada módulo de negocio al construirlo; roles personalizados en pantalla (fase 2). Las reglas ya llegan a la caja sin red, con el PIN (abajo).

**Usuarios con PIN en la caja (decidido el 14 dic 2026).** El cajero entra a la caja con su PIN y la caja revisa sus permisos con CASL, sin red (regla 1).

1. **El PIN.** Exactamente 6 dígitos. Se rechazan los triviales: repetidos (`000000`), en escalera (`123456`, `987654`) o con un patrón corto (`121212`, `123123`). Se guarda en `User.pinHash` como scrypt con sal por usuario (N = 2^15, unos 170 ms en un PC), en el formato de las contraseñas.
   - La implementación es `hashPin`/`verifyPin` de `libs/shared/authz`, en JavaScript puro (`@noble/hashes`). Android no tiene `node:crypto`, y backend y caja deben dar el mismo resultado.
   - La persona lo pone en app-admin («Mi PIN de caja») con `setMyPin(pin, password)`. Pide la contraseña actual, para que una sesión olvidada no baste. Tiene límite de intentos por IP.
   - `resetUserPin(userId)` lo borra; exige `update User`.
   - Para soporte y pruebas: `echo <PIN> | npx nx run app-backend:set-pin -- --tenant <slug> --email <correo> --operator <correo> [--clear]`. El PIN entra por la entrada estándar, nunca como argumento.
2. **Por `syncPull`.** `User` viaja con nombre, hash del PIN, activo y los roles que aplican en la sucursal de la caja. Si no tiene ningún rol en esa sucursal, el hash no viaja (`pinHash: null`): esa caja no lo necesita, y así hay menos PIN que probar si alguien se lleva la base. `Role` viaja con sus reglas en JSON. Nunca viajan la contraseña ni el correo. Triggers en `User`, `UserRole` y `Role`; un cambio solo de `updatedAt` no se anota.
3. **En la caja** (migración local 7: `pos_user`, `pos_role`, `pos_user_role`, `pin_attempt`; vuelve a pedir el pull desde 0).
   - `signIn(userId, pin)`: se elige el usuario de una lista (`listPosUsers`) y se digita el PIN. Solo aparece y entra quien tiene algún rol activo en la sucursal; sin rol da `NOT_ALLOWED` sin gastar intentos. Los hashes llevan sal, así que la caja no puede buscar a alguien solo por su PIN.
   - Bloqueo por intentos: 5 PIN errados seguidos bloquean a ese usuario 5 minutos, y cada bloqueo nuevo duplica la espera. Un PIN correcto reinicia la cuenta. Quien adivina nunca acierta, así que su espera sigue creciendo. Un acierto que termina después de que otro intento en paralelo bloqueó al usuario no entra ni borra el bloqueo.
   - Los permisos son las reglas de sus roles, con `${user.id}` reemplazado. Se validan regla por regla con `rulesFromRoles` (igual en el backend): un permiso que no se entiende se descarta; una prohibición (`inverted`) que no se entiende, o un rol cuyas reglas no son una lista, niega todo al usuario, porque descartarla dejaría pasar lo que otro rol da. Las reglas de todos los roles se juntan con los permisos primero y las prohibiciones al final: en CASL decide la última regla que aplica, y así la prohibición de un rol no la anula el permiso de otro.
   - Si la terminal cambia de sucursal, la caja borra los roles de todos los usuarios en la misma transacción. Nadie entra ni vende hasta que la recarga desde 0 traiga los roles de la sucursal nueva.
   - `completeSale` exige un cajero activo de la caja con `create Sale` como él mismo. Si no, da `CASHIER_NOT_ALLOWED`, sin escribir nada ni consumir el consecutivo. La exigencia empieza cuando la caja recibió su primer usuario por pull: una caja recién actualizada sin red, o de un cliente cuya base aún no tiene la migración de usuarios (oleadas, regla 12), sigue vendiendo como antes. Los usuarios desactivados se quedan en la caja, así que la exigencia no se pierde.
   - `authorize(supervisorId, pin, acción, tema)` devuelve `authorizedBy`. Queda listo para anular, devolver y dar descuentos cuando se construyan.
4. **Seguridad asumida.** Para verificar sin red, la caja tiene el hash del PIN. Quien se lleve la base y su llave puede probar todos los PIN fuera de línea; con 6 dígitos y este costo son unas 28 horas por núcleo. Las defensas son la base cifrada (SQLCipher, llave en `safeStorage` o Keystore), el hash lento y el bloqueo. El PIN solo sirve dentro de la caja: nunca entra a app-admin ni a la API.
5. **Riesgo aceptado.** Un PIN cambiado o borrado, o un rol quitado, sigue sirviendo en una caja sin red hasta su próximo `syncPull`. El bloqueo por PIN compara con el reloj del equipo: quien adelanta la hora lo levanta antes (para eso hace falta administrar el equipo).

Pendientes: la pantalla de entrada en app-pos (va con la pantalla de venta); las operaciones que usan `authorize`; usuarios de varias sucursales con roles distintos (el MVP tiene una sola sucursal).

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

## 6. Versiones del stack: las dos principales están vigentes

NestJS 12 y Angular 22 existen y tienen soporte activo, así que el stack propuesto se mantiene. Solo se ajusta NestJS a la última versión menor.

| Pieza                                             | Propuesta original | Recomendado                                   | Estado verificado (18 nov 2026)                                                                                       |
| ------------------------------------------------- | ------------------ | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| [NestJS](https://endoflife.date/nest)             | 12.3               | ^12.5                                         | v12 estable desde el 27 de agosto de 2026; 12.5.0 publicada el 12 de noviembre de 2026. Núcleo en ESM y TypeScript 6. |
| [Angular](https://endoflife.date/angular)         | 22                 | ^22 (última menor)                            | Publicada el 3 de junio de 2026. Soporte activo hasta junio de 2027 y LTS hasta junio de 2028.                        |
| Node.js                                           | —                  | LTS vigente que cumpla el mínimo de NestJS 12 | NestJS 12 pide Node 20.19+ o 22.12+.                                                                                  |
| Nx, Prisma, Ionic, Capacitor, Electron, TailAdmin | Sin versión        | Última estable al crear el repo               | Por verificar el día que se inicie el monorrepo.                                                                      |

**Un dato que favorece el plan.** [Angular pasó a un lanzamiento mayor por año](https://angular.love/angular-new-release-cycle-release-schedule-change-explained): no habrá Angular 23 a finales de 2026 y su fecha objetivo es junio de 2027. Angular 22 da un año completo de estabilidad para construir el MVP.

**Política de actualización.**

- Versiones exactas en `package.json` (sin `^` en producción) y un solo `package.json` en la raíz del monorrepo, como recomienda Nx.
- Renovate con actualizaciones de parches automáticas y menores agrupadas por semana.
- Las versiones mayores se migran en una rama propia con `nx migrate`, una vez al año, después del primer parche de la nueva versión.
- appPos tiene actualización automática (Electron) y por tienda (móvil). El backend acepta como mínimo la versión anterior del protocolo de sync y bloquea con aviso las cajas demasiado viejas.

## 7. Alcance del MVP: minimercados y tiendas, una sucursal, varias cajas

El MVP apunta a minimercados, tiendas de barrio y droguerías pequeñas; el piloto también arranca con ellos (confirmado). Usan el núcleo completo (catálogo, inventario, caja, DIAN) sin la complejidad de mesas, comandas y red local de un restaurante. Todo lo que se construye para ellos lo reutilizan después los demás nichos.

**Regla de diseño.** El modelo de datos nace completo (variantes, varias bodegas, recetas, lotes, mesas y comandas) aunque la interfaz del MVP muestre solo una parte. Agregar una columna a cientos de bases después es caro; ocultar una pantalla no cuesta nada.

| Módulo              | Dentro del MVP                                                                                           | Fuera (fase)                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Plataformas de caja | Windows (Electron) y Android                                                                             | iPad (2)                                                                   |
| Venta               | Código de barras, búsqueda, productos simples y pesables con báscula de etiqueta, descuentos con permiso | Promociones 2x1 y por volumen (2), variantes en pantalla (2)               |
| Pagos               | Efectivo, tarjeta sin integrar, transferencia y billeteras con referencia manual, pagos mixtos           | Datáfono integrado y QR de pago (2)                                        |
| Caja y turnos       | Apertura, cierre, arqueo, entradas y salidas de efectivo                                                 | Propinas (2)                                                               |
| Inventario          | Stock por bodega, kardex, costo promedio, alertas de mínimo, entrada por compra, lotes y vencimientos    | Proveedores y órdenes de compra (2), traslados entre sucursales (2)        |
| Fiscal              | Tiquete POS electrónico, factura electrónica, notas, contingencia                                        | Documento soporte (3)                                                      |
| Impuestos           | IVA, impoconsumo, saludables con vigencias                                                               | Retenciones (2)                                                            |
| Usuarios            | Roles admin, supervisor y cajero con permisos clave en CASL                                              | Roles personalizados en pantalla (2)                                       |
| Clientes            | Ficha para facturación y búsqueda por documento                                                          | Fiados (2), puntos y tarjetas de regalo (3)                                |
| Reportes            | Ventas del día, por cajero, por producto, impuestos, exportación a Excel                                 | Rentabilidad, horas pico, comparativos (2), conectores contables (3)       |
| Restaurantes        | — (modelo de datos incluido)                                                                             | Mesas, comandas, cocina, hub local, modificadores, recetas, domicilios (2) |
| Tienda virtual      | —                                                                                                        | appPublic y appMovil (3)                                                   |

**Lo que el MVP debe demostrar.** Que una caja vende y factura 8 horas sin internet y concilia todo al volver. Que un cliente nuevo queda operando en un día, con su proyecto Neon creado automáticamente. Que la DIAN valida el 100 % de los documentos, incluidos los de contingencia.

**Fases siguientes.** La fase 2 suma el módulo de restaurantes y el de moda (variantes, etiquetas, promociones), más fiados y datáfono integrado; los fiados pueden adelantarse si las tiendas de barrio los piden en el piloto. La fase 3 suma la tienda virtual (appPublic y appMovil), fidelización y conectores contables.

## 8. Pruebas de concepto y decisiones abiertas

Antes de construir módulos de negocio hay cuatro pruebas de concepto que pueden cambiar la arquitectura. Conviene hacerlas en las primeras 3 a 4 semanas, en este orden:

- [ ] **Fiscal:** emitir un tiquete POS electrónico y una factura a través del proveedor elegido, en el ambiente de habilitación de la DIAN, incluido un documento en contingencia transmitido después.
  - **Paso 1 superado el 7 dic 2026, sin proveedor:** CUDE, huella del software y URL del QR en `libs/shared/fiscal-co`, verificados con el ejemplo oficial del anexo técnico.
  - **Hallazgo para el proveedor:** el anexo es ambiguo entre el PIN del software y la clave técnica del rango. En cualquier caso, ese secreto tiene que estar en cada caja para calcular el CUDE sin red.
  - Resultados en `docs/pruebas-de-concepto/fiscal.md`.
- [x] **Offline:** dos cajas Electron venden el mismo producto sin red durante una hora y, al reconectar, el stock y los consecutivos cuadran. Superada **con salvedades** el 1 dic 2026: la hora se comprimió, la simulación con fallas de red corre en Node con la base cifrada real (dos cajas Electron contra el servidor, sin fallas inyectadas, desde el 11 dic 2026). Android se probó el 16 dic 2026 con una caja en el emulador. `StockBalance` se materializa desde el 15 dic 2026, con la contención de dos cajas probada. Resultados, salvedades y hallazgos en `docs/pruebas-de-concepto/offline.md`.
- [x] **Neon + Prisma:** crear 200 proyectos por API y medir arranque en frío, memoria por `PrismaClient` y tiempo de una migración en todos. Superada **con salvedades** el 7 dic 2026.
  - **Criterio ajustado (aprobado el 7 dic 2026):** se midió con 90 proyectos en el plan Free y se proyectó a 200. El escalón real de 200 queda para antes de producción, en Scale.
  - **Resultado:** se mantiene la base por cliente, con dos condiciones: el caché de `PrismaClient` necesita un tope, porque cada cliente ocupa unos 7 MB, y el job de migraciones corre en la región de Neon, con reintentos.
  - Resultados en `docs/pruebas-de-concepto/neon.md`.
- [ ] **Hardware:** imprimir el tiquete con QR y abrir el cajón desde Electron (USB) y desde Android (red y Bluetooth) con los equipos de la lista corta.
  - **Fase 1 superada el 7 dic 2026, sin equipos:** bytes ESC/POS en `libs/pos/hardware` y puente IPC de Electron, probados contra una impresora virtual por red (20 de 20 en Electron, 30 pruebas unitarias).
  - **Faltan** la impresora USB (fase 2) y Android (fase 3). Esperan la lista corta de equipos.
  - Resultados en `docs/pruebas-de-concepto/hardware.md`.

Mientras se elige el proveedor fiscal, las pruebas offline, Neon y hardware pueden avanzar porque no dependen de él.

| Decisión abierta            | Opciones                                                                                   | Recomendación                                                                                         | Quién la cierra                               |
| --------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Modelo de habilitación DIAN | Cada comercio con nuestro software; ser proveedor tecnológico; integrarse con un proveedor | Integrarse con un proveedor en el MVP detrás de `FiscalGateway` (decidido el 18 de noviembre de 2026) | Cerrada                                       |
| Proveedor tecnológico       | Bilidox, Habbiles, The Factory HKA                                                         | Elegir tras la demo técnica                                                                           | Equipo, con las respuestas de los proveedores |
| Numeración en contingencia  | La misma del tiquete electrónico o una aparte                                              | Confirmar antes de construir el flujo offline                                                         | Asesor tributario                             |
| Nicho del piloto            | Minimercados o restaurantes                                                                | Decidido: minimercados (sección 7)                                                                    | Cerrada el 18 de noviembre de 2026            |
| Escritorio                  | Electron o Tauri                                                                           | Electron (sección 1)                                                                                  | Equipo técnico                                |
| Modelo multi-tenant final   | Base por cliente o híbrido                                                                 | Base por cliente: la prueba de Neon pasó con salvedades (7 dic 2026, `pruebas-de-concepto/neon.md`)   | Confirmar con el escalón de 200 en Scale      |

**Riesgo principal.** El módulo fiscal es el camino crítico: sin habilitación ante la DIAN no hay piloto con clientes reales. Elegir el proveedor tecnológico y firmar con él es la primera tarea, en paralelo con las pruebas de concepto.

## Fuentes

- [Resolución 165 de 2023, compilación jurídica DIAN](https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0165_2023.htm)
- [Resolución 000165, texto en CIJUF (artículos 21 y 37)](https://cijuf.org.co/normatividad/resolucion/2023/resolucion-000165.html)
- [NestJS en endoflife.date](https://endoflife.date/nest)
- [Angular en endoflife.date](https://endoflife.date/angular)
- [Nuevo ciclo de lanzamientos de Angular (angular.love)](https://angular.love/angular-new-release-cycle-release-schedule-change-explained)
- [Neon: base de datos por tenant](https://neon.com/faqs/postgres-services-saas-tenant-database-provisioning)
- [Precios de Neon 2026 (Jet Admin)](https://www.jetadmin.io/blog/neon-pricing/)
- [Precios oficiales de Neon](https://neon.com/pricing)
- [DIAN: instructivo de registro y habilitación](https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/?p=333)
- [DIAN: 3 pasos para facturar electrónicamente](https://www.dian.gov.co/Prensa/Paginas/NG-3-pasos-para-facturar-electronicamente.aspx)
- [DIAN: listado de proveedores tecnológicos autorizados](https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/proveedores-tecnologicos/)
- [Concepto DIAN 13246 de 2025](https://incp.org.co/wp-content/uploads/2025/09/Concepto-13246-de-2025-DIAN.pdf)
- [Actualícese: elementos clave del POS electrónico](https://actualicese.com/elementos-clave-que-debes-conocer-del-nuevo-pos-electronico/)
- [Bancolombia: documentos equivalentes electrónicos](https://blog.bancolombia.com/negocios/documentos-equivalentes-electronicos/)
- [Globho: documento equivalente electrónico](https://globho.com/?p=3391)
