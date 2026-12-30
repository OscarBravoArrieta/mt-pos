# Protocolo de sincronización

Parte de la arquitectura (`docs/arquitectura.md`). Texto movido de §2 y §5 el 22 dic 2026, sin cambiar las decisiones: cada una conserva su fecha.

## Flujo

**Protocolo de sincronización.**

1. Cada operación local se guarda en una tabla `outbox` con id UUIDv7, `terminalId`, secuencia local y hora del dispositivo, en la misma transacción que el cambio.
2. Un worker envía lotes con la mutación `syncPush`. El servidor es idempotente: un evento repetido se ignora por su id. Detalle del lote y de los casos de idempotencia en «Lote de `syncPush`», más abajo.
3. El servidor escribe cada cambio de datos maestros en un `change_log` con versión creciente por tenant.
4. La caja pide `syncPull(desdeVersion)` y aplica los cambios. Una suscripción GraphQL solo avisa que hay novedades; los datos siempre llegan por pull.
5. Si la caja estuvo offline más de lo que guarda el `change_log`, hace una recarga completa del catálogo.

## `syncPull`

**`syncPull` (decidido el 11 dic 2026; tipos en `libs/shared/contracts/src/lib/sync-pull.ts`):**

- **Bitácora.** Triggers de Postgres escriben `ChangeLog` en la misma transacción que el cambio. Así ningún camino de escritura se la salta: ni app-admin ni los scripts. Cubren la terminal, las variantes (y su producto), los medios de pago, los rangos DIAN, las tarifas de impuestos, los códigos de barras, los formatos de la etiqueta de báscula, los usuarios con su PIN y los roles. Mover solo `nextNumber` de un rango no se anota. Asignar o quitar un impuesto a un producto anota sus variantes; cambiar un impuesto anota todas sus tarifas.
- **Orden de commit.** Quien escribe en la bitácora toma antes un bloqueo de transacción (`pg_advisory_xact_lock`), una vez por sentencia y antes de tocar filas. Así las versiones se ven en orden de commit, y la caja no se salta una versión que se confirmó tarde. Las escrituras de datos maestros de un tenant van en fila; las ventas no pasan por ahí.
- **Consulta.** `syncPull(terminalId, sinceVersion, limit)` devuelve `{ toVersion, hasMore, changes[] }`.
  - Cada cambio trae la fila vigente, una sola vez por página y en orden de versión.
  - Solo llega lo global, lo de la sucursal de la caja, su propia terminal y sus rangos. Un rango de otra terminal llega sin datos.
  - **Rangos: no se mueven ni se parten (decidido el 17 dic 2026; regla 6).**
    - Un rango asignado a una terminal no cambia de terminal: el trigger `NumberingRange_keep_terminal` lo rechaza (migración `20261217180000_numbering_range_keeps_terminal`). El servidor no sabe cuántos números consumió la caja, porque `nextNumber` lo mueve solo la venta y puede haber ventas sin red. Si el rango pasara a otra caja, esa caja repetiría números. app-admin debe ofrecer cerrar un rango y no moverlo.
    - **Rangos que no se parten ni se solapan (decidido el 23 dic 2026, revisión del PR #41).** «Cerrar y crear otro con otro `rangeFrom`» repetía números igual que mover, si la caja anterior había vendido sin red. Ahora, con el trigger `NumberingRange_fixed` (migración `20261223120000_numbering_range_fixed`):
      - Dos rangos del mismo (`documentType`, `prefix`) no se solapan, activos o cerrados. **Un rango nuevo para otra caja sale de otra resolución o de otro prefijo, nunca de partir uno asignado.**
      - Un rango asignado a una terminal, o con documentos fiscales, no cambia `documentType`, `prefix` ni `rangeFrom`, no baja `rangeTo` y no se borra. Cerrarlo es `active = false`. El tope puede subir si no choca con otro rango.
      - Un rango sin terminal y sin documentos se puede corregir o borrar. Ningún rango empieza antes del 1 ni después de donde termina. El id de un rango asignado tampoco cambia: la caja lo tomaría por uno nuevo y numeraría desde el inicio.
      - El prefijo se compara sin mayúsculas ni espacios de los lados: «SETP», «setp» y «SETP » son el mismo.
      - Un UPDATE que repite los mismos números (cerrar mandando la fila completa) no se revisa contra solapes, para poder cerrar uno de dos rangos que ya se solapaban.
      - Los rangos no se escriben en REPEATABLE READ: el chequeo de solape no vería lo confirmado por otra transacción. Prisma usa el nivel de la base (READ COMMITTED).
      - El chequeo de solape toma un bloqueo de transacción por (`documentType`, `prefix`): dos escrituras a la vez no lo burlan.
      - La migración no corrige rangos que ya se solapen (los dos pudieron numerar) ni detiene la oleada. El job de migraciones los vuelve a buscar después de cada tenant y los registra para revisión (docs/specs/tenancy.md, «Revisión de datos»).
      - **Rangos que ya tuvieron terminal (`assignedAt`).** La columna se llena la primera vez que el rango recibe una terminal y no se borra. Un rango con `assignedAt` cuenta como en uso aunque ya no tenga terminal: no se asigna a otra, no se parte y no se borra. Cubre los rangos que perdieron su terminal antes de la llave `RESTRICT`, cuya caja pudo vender sin red sin que esas ventas hayan llegado.
        - El relleno marca los rangos con terminal y los huérfanos que tienen en la bitácora una fila con sucursal (solo se anota sucursal mientras el rango tiene terminal). La compactación no borra esa fila: solo borra una si hay otra más nueva con la misma sucursal, y las de un huérfano llevan sucursal nula. Quedan sin marca los que perdieron su terminal antes de que existiera la bitácora (migración `20261211150000`, cuyo relleno los anotó sin sucursal). Un huérfano conocido se marca a mano con `UPDATE "NumberingRange" SET "assignedAt" = now() AT TIME ZONE 'UTC' WHERE "id" = …`, que el trigger permite. Límite aceptado; el piloto aún no empieza.
        - Es conservador a propósito: un rango al que se le quitó la terminal antes del 17 dic 2026 (asignado por error, por ejemplo) también queda marcado, y sus números no se vuelven a usar. Para liberarlo, soporte verifica que ninguna caja lo descargó (`DeviceSyncState` y la bitácora de la terminal), quita la marca con el trigger desactivado en una transacción y deja registro de por qué. No hay comando para esto.
        - Asignar una terminal también revisa el solape: un rango libre que se solapa con otro (de antes de la migración) no se entrega a una caja. Cerrarlo sí se puede.
        - La revisión del job lista los rangos marcados sin terminal que siguen activos, para que soporte decida.
      - Esto supera la explicación de la migración `20261217180000_numbering_range_keeps_terminal` («cierre y cree otro con otro `rangeFrom`»), que no se edita para no cambiar su checksum.
    - Se permite asignar un rango sin terminal, si ningún documento fiscal lo usó. Una terminal con rangos no se puede borrar (`NumberingRange.terminalId` con `RESTRICT`, desde la misma migración): se da de baja con `deletedAt`. Antes, borrar una terminal que solo había descargado y vendido sin red dejaba su rango sin terminal y asignable a otra. El caso «el rango queda sin terminal porque se borró la suya» que admite `NumberingRange_keep_terminal` ya no ocurre.
    - Cuando un rango cambia de terminal en esos casos, se anota además como global (`branchId` nulo). Le llega a todas las cajas, pero solo la dueña recibe los datos; las demás lo desactivan o no tienen nada que desactivar. Si una terminal cambia de sucursal, sus rangos se anotan con la nueva, para que la carga desde 0 los traiga (migración `20261217170000_change_log_range_moves`, que además rellenó una fila global por rango).
  - Con `sinceVersion = 0` llega todo: es la carga inicial. La migración rellenó la bitácora con lo que ya existía. La compactación (abajo) no cambia eso: esa misma consulta sirve de recarga completa mientras no se poden las filas de borrado.
- **En la caja.** Cada página se aplica en una transacción local junto con `sync_state.last_pulled_version`.
  - La página que trae su terminal enrola la caja (`terminal_config`). En una caja nueva no suele ser la primera: su terminal se creó después que el catálogo, y lo creado después (sus rangos DIAN, productos nuevos) llega en páginas posteriores.
  - **Primera descarga (decidido el 18 dic 2026).** La caja enrolada no vende hasta terminar su primera descarga completa: la última página (sin `hasMore`) marca `sync_state.initial_pull_at` en la misma transacción. Mientras tanto, la venta se rechaza con `INITIAL_PULL_PENDING` sin escribir nada, y app-pos muestra «Descargando sus datos del servidor…» (`SyncStatus.ready` falso). Si la red se corta a mitad, la caja sigue así hasta completarla. Es la única excepción a vender sin red (regla 1): una caja que nunca terminó de descargar puede no tener productos ni rango DIAN. Se marca una sola vez; una recarga desde 0 por cambio de sucursal no la quita. La migración local 9 dio por descargadas las cajas que ya estaban enroladas, salvo las que no tienen impuestos: una caja que salta desde antes de la migración local 5 llega con la recarga desde 0 pendiente y sin tarifas, y vendería todo como excluido, así que no vende hasta completar la recarga, aunque no haya red (decidido el 19 dic 2026). Se reconoce porque `tax_rate` está vacía y `last_pulled_version = 0`; una caja que viene de la 5 o la 6 también tiene `last_pulled_version = 0` (la 6 y la 7 piden recargar desde 0 por códigos de barras y usuarios), pero ya tiene tarifas y sigue vendiendo (corregido el 24 dic 2026, revisión de migraciones; `TaxRate` es global, así que toda caja que recibió los impuestos tiene filas). Dos límites aceptados: una caja de un comercio sin ninguna tarifa configurada, que viene de la 5 o la 6, sigue bloqueada sin red hasta completar la recarga, como con la condición anterior; y una caja que quedó a mitad de la recarga de la 5, con tarifas pero sin todas sus `variant_tax`, vende como antes de la versión 9 (esas variantes como excluidas). Toda migración local futura que pida recargar desde 0 porque a la caja le faltan datos para vender bien debe borrar también `initial_pull_at`. Incluso da por descargada una que se actualizó a mitad de su primera descarga: esa queda como antes (sin rango, la venta falla con `NO_NUMBERING_RANGE`), en vez de bloquear sin red a cajas que ya vendían. Si la caja tiene además un problema pasajero (sin red, servidor, sesión o comercio suspendido), app-pos dice que aún no puede vender, no el aviso de ese problema.
  - La terminal trae `active`, pero la caja no lo usa (decidido el 18 dic 2026): una terminal inactiva o borrada en el servidor sigue vendiendo. Para detener una caja se revoca (`dispositivos.md`, punto 7).
  - Lo borrado queda inactivo, nunca se borra.
  - Un rango nuevo abre su `numbering_cursor`. Uno existente solo cambia tope, vigencia y estado; `next_number` lo mueve únicamente la venta (regla 6).
- **Impuestos (decidido el 12 dic 2026).**
  - Llegan todas las versiones de cada tarifa (`TaxRate`, global), con el código, la clase y el código DIAN de su impuesto. Así una tarifa futura ya está en la caja cuando entra en vigencia.
  - Cada variante trae `taxes: [{ taxId, rateId }]`, los impuestos de su producto.
  - Al vender, la caja resuelve con `shared/tax` la versión de la serie vigente a la fecha de la venta (medianoche de Colombia). La línea guarda copia en `sale_line_tax` y la envía en `SaleCompleted`.
  - La copia lleva la versión aplicada (`rateId`), el cálculo y la unidad gravada (decidido el 19 dic 2026; migración local 10 y `20261219150000_sale_line_tax_rate_copy`, sin llave foránea a `TaxRate`). El servidor no recalcula, pero revisa la copia contra sus sumas y contra el `Tax` y el `TaxRate` que nombra; lo que no cuadra se aplica igual y queda como incidencia en `SyncConflict`. Detalle en `motor-impuestos.md` §3.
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
  - `ScaleLabelFormat` es de la sucursal (ver `docs/arquitectura.md` §3). Uno apagado llega con `active: false`. Uno borrado, o que pasó a otra sucursal, llega sin datos y la caja lo quita: es configuración y ninguna venta lo referencia.
  - Si la terminal cambia de sucursal, la caja quita todos sus formatos y vuelve a pedir el pull desde 0. Los de la sucursal nueva tienen versiones que ya había pasado.
  - En la caja quedan en `barcode` y `scale_label_format` (migración local 6, que vuelve a pedir el pull desde 0, como la 5).
  - El servidor consulta cada entidad solo si la página la trae: una base que todavía no recibe la migración de los formatos sigue respondiendo.
- **Compactación (decidido el 17 dic 2026).**
  - `npx nx run app-backend:compact-change-log -- --tenant <slug> | --all [--older-than-days 30] [--batch-size N]` borra cada fila de `ChangeLog` de más de 30 días que tiene otra más nueva de la misma `(entity, entityId, branchId)`, con el `branchId` nulo como un valor más. De cada grupo queda solo la más nueva. Código en `libs/backend/feature-sync/src/lib/change-log/change-log-compaction.ts`.
  - Ninguna caja necesita recargar. La página trae la fila vigente, no la histórica, y la fila que queda tiene una versión mayor que las borradas: desde cualquier versión, al terminar de paginar, la caja queda igual.
  - Se agrupa también por sucursal: un formato de báscula que cambia de sucursal deja una fila con la anterior, y esa fila es la que le avisa a la caja de esa sucursal que el formato salió.
  - **Horizonte de 30 días.** Lo que sí cambia es el estado entre páginas. Ya sin compactar, una página puede traer una entidad que referencia algo que la caja aún no tiene (la tarifa de una variante, la variante de un código de barras, el rol de un usuario): la página manda el estado vigente, no el de la fila que lee, así que una variante puede llegar con una tarifa que viene en la página siguiente. Compactar agranda esa ventana: la referencia que la caja nunca tuvo puede quedar con una versión muy posterior. Si la caja aplica una página y pierde la red, esa venta se rechaza (`TAX_NOT_CONFIGURED`, código desconocido, cajero sin permisos) hasta la siguiente. Falla cerrada, pero va contra la regla 1. Por eso solo se borran filas de más de 30 días, con el reloj de la base: ese estado más largo queda para la carga inicial, los pulls desde 0 de las migraciones locales y las cajas que llevan más de 30 días sin red. La base local no tiene llaves foráneas en los datos maestros, y la venta resuelve las referencias al vender.
  - **Caso aceptado: recarga por cambio de sucursal (revisión del PR #40, 22 dic 2026).** Al cambiar de sucursal, la caja borra los roles de cada usuario (`pos_user_role`) y pide el pull desde 0 sin borrar `initial_pull_at`: sigue habilitada para vender, pero cada cajero recupera sus roles cuando llega la página con su fila `User`. Compactada, esa fila puede quedar mucho más adelante que la del relleno inicial. Si la red se corta a mitad de la recarga, esos cajeros no entran hasta la siguiente página. El bloqueo ya existía (revisión del PR #27); la compactación lo alarga. Se acepta como está.
  - El comentario de la migración `20261217150000_change_log_compaction_index` cita todavía `docs/arquitectura.md` §2: no se edita, porque cambiaría el checksum de una migración ya aplicada.
  - Revisa hasta la versión mayor anterior al horizonte al empezar, por lotes de versiones (10.000 por defecto), cada uno en su sentencia. No toma el bloqueo de la bitácora: borrar una fila que tiene otra más nueva no cambia el orden de commit. Se puede correr en horario de venta, y repetirla no cambia nada.
  - Con `--all` recorre los comercios `ACTIVE` y `SUSPENDED` uno tras otro; el fallo de uno no detiene a los demás (salida 1).
  - Índice `(entity, entityId, version)` (migración `20261217150000_change_log_compaction_index`, solo agrega). Sin él cada lote sería lentísimo: un tenant que aún no recibe la migración falla con `INDEX_MISSING` sin tocar nada, y con `--all` se reporta y se sigue con el siguiente.
  - Por ahora se corre a mano. Programarla y podar las filas de borrado son otra entrega.

## `syncPush`

**Lote de `syncPush`** (decidido el 30 nov 2026; tipos en `libs/shared/contracts/src/lib/sync-push.ts`):

- **Envío:** `{ terminalId, deviceSentAt, appVersion, protocolVersion, events[] }`, con los eventos en orden de `localSeq`.
- **Respuesta:** `{ serverTime, serverProtocolMin, results[] }`; cada resultado es `{ eventId, status, error? }`.
- **Estados:**
  - `APPLIED`: aplicado, ahora o antes (duplicado).
  - `REJECTED`: regla de negocio; queda para revisión.
  - `FAILED`: error técnico; la caja reintenta.
  - `CONFLICT`: misma `(terminalId, localSeq)` con otro `eventId`, o el mismo `eventId` desde otra terminal; queda para revisión y la caja sigue con los eventos siguientes.
  - **Venta que ya existe (decidido el 22 dic 2026, revisión del PR #35).** Un `SaleCompleted` cuyo `saleId` ya llegó con otro evento es `CONFLICT` `SALE_ID_EXISTS`.
    - El handler busca la venta antes de crearla y lanza `ConflictEventError` (`libs/backend/feature-sync/src/lib/event-handler.ts`): no se escribe nada ni se reintenta, y el sobre queda en `SyncConflict` con la terminal y el `localSeq` de la venta que ya estaba.
    - Antes caía en la llave única: tres reintentos de la transacción y `REJECTED` `DUPLICATE_UNIQUE_VALUE`, sin decir qué venta era.
    - Cuándo pasa: una caja con la base cambiada (respaldo restaurado, base nueva) repite un cobro con el `saleId` que la pantalla guardó (ver «Ventas idempotentes» en `dispositivos.md`). Es un posible doble cobro: el cliente pagó dos veces y el número de la segunda venta no llega a la DIAN. Lo resuelve soporte con una devolución o una nota (regla 2).
    - Si dos eventos con el mismo `saleId` llegan a la vez, uno choca con la llave, se reintenta y en el reintento encuentra la venta: también responde `SALE_ID_EXISTS`.
    - La caja lo trata como cualquier `CONFLICT`: lo aparta para revisión (`needs_review`) y sigue. Una caja anterior recibe un código que no conoce y hace lo mismo.
- Los casos de idempotencia del servidor están en la skill `.claude/skills/nuevo-evento-sync`.

## Capacidades del servidor

**Capacidades del servidor** (decidido el 15 dic 2026; `SYNC_CAPABILITIES` en `libs/shared/contracts/src/lib/sync-capabilities.ts`):

- `syncServerInfo` responde `{ serverTime, serverProtocolMin, capabilities[] }`. Cada capacidad es un texto que nombra un campo opcional del protocolo: hoy `lastReceivedSeq` (respuesta de `syncPush` y `syncPull`), `pairingLastLocalSeq` (entrada de `pairDevice`) y `staleBaseClearance` (`staleClearedAt` en la respuesta de `syncPush` y `syncPull`; «Base restaurada»). Desde el 29 dic 2026 también nombra tipos de evento: `drawerOpened`, `cashShifts` y `cashMovements`.
- Regla: todo campo opcional nuevo que la caja pida al servidor o le envíe se anuncia como capacidad, y la caja solo lo usa si el servidor lo anunció. Un backend anterior rechaza la consulta entera por un campo que no conoce; así una caja nueva sigue sincronizando y emparejándose, y no hace falta desplegar el backend antes que las cajas (regla 12).
- **Tipos de evento nuevos (decidido el 29 dic 2026).** Un backend que no conoce un tipo de evento lo deja `REJECTED` (`UNSUPPORTED_EVENT_TYPE`) para siempre. Por eso todo tipo nuevo se anuncia como capacidad y se agrega a `EVENT_CAPABILITIES` (`sync-capabilities.ts`): `SyncWorker` no lo toma del outbox mientras el servidor no lo anuncie. Hoy: `DrawerOpened` → `drawerOpened`; `ShiftOpened` → `cashShifts`, que además activa los turnos en la caja (docs/specs/turnos.md); `CashMovementRecorded` y `ShiftClosed` → `cashMovements`. `ShiftClosed` cambió de capacidad el 30 dic 2026: un tipo ya anunciado pasa a una capacidad más nueva cuando su contenido puede traer algo que un backend anterior rechaza (aquí, un efectivo esperado negativo).
  - El evento retenido conserva su estado y su `localSeq`, sigue contando como pendiente y no frena a los demás. El servidor ya acepta un `localSeq` menor que otros recibidos.
  - Sin un latido correcto desde que arrancó la caja, se retiene. Si un latido falla, valen las capacidades conocidas.
  - Cubre también un backend revertido: la caja vuelve a retener desde el siguiente latido.
  - Límite: si conviven réplicas de dos versiones, el latido puede responderlo la nueva y el envío la anterior, y ese evento queda `REJECTED`. Lo mismo si la reversión cae entre el latido y el envío. Al desplegar, no se dejan réplicas de dos versiones atendiendo a la vez más que lo que dura el relevo.
- Van como texto y no como enum de GraphQL: una caja anterior ignora una capacidad que no conoce en vez de fallar.
- La caja guarda en memoria las capacidades del último latido (corre antes de cada envío). Mientras no las conoce, no pide campos opcionales; si el latido falla, conserva las que ya sabía. Un latido con error del servidor no detiene el envío: si es el primero tras arrancar, ese ciclo va sin `lastReceivedSeq` y una base restaurada se marca en el siguiente (unos 15 s), salvo que antes llegue `LOCAL_SEQ_REUSED`.
- `pairDevice` consulta antes `syncServerInfo` (es pública) solo si la caja tiene terminal enrolada, que es cuando enviaría `lastLocalSeq`.
- Un cambio que la caja no puede omitir no es una capacidad: sube `SYNC_PROTOCOL_VERSION`.
- Límite: el campo `capabilities` existe desde el primer despliegue; no hay respaldo para un backend sin él. Ese backend rechazaría `syncServerInfo` entero: la caja no mediría el reloj y no podría volver a emparejarse con terminal enrolada. Si algún día hace falta, el respaldo es reintentar sin `capabilities` solo ante `GRAPHQL_VALIDATION_FAILED`.

## Eventos que no se aplican de inmediato

**Eventos que el servidor no puede aplicar de inmediato** (decidido el 1 dic 2026):

- **Dependencia pendiente:** si una venta llega antes que algo de lo que depende (su turno abierto offline, un producto o un medio de pago que aún no está en la nube), el servidor responde `FAILED` con el código `MISSING_DEPENDENCY` y la caja reintenta. Cuando la dependencia llega, la venta se aplica. Si pasan 24 horas desde el primer intento, pasa a revisión (`REJECTED`, `DEPENDENCY_TIMEOUT`). Ninguna venta válida se pierde por el orden de llegada. Excepción (30 dic 2026): si lo que falta es el turno, la venta, la apertura del cajón o el movimiento de efectivo no se rechaza; se aplica sin turno, con incidencia en `SyncConflict` (docs/specs/turnos.md §4).
- **Consecutivo DIAN repetido:** la venta, sus pagos y su movimiento de inventario se aplican igual, porque la venta ocurrió y el stock debe seguir siendo la suma real de movimientos. Solo el documento fiscal no se crea: queda como incidencia en `SyncConflict` para revisión fiscal antes de transmitirlo a la DIAN.
- Al cliente solo le llega un código corto (`SyncErrorCode` en `libs/shared/contracts`); el detalle queda en el servidor.

## Caja que pierde su base local

**Caja que pierde su base local** (decidido el 30 nov 2026): se vuelve a enrolar como una terminal nueva, con otro `terminalId`, su propia secuencia `local_seq` desde 1 y su propio rango DIAN. La terminal anterior se da de baja en appAdmin. Así ningún `(terminalId, localSeq)` se repite, aunque se hayan perdido eventos sin enviar.

## Reloj

**Reloj.** Se guardan dos horas por evento: la del dispositivo y la de recepción en el servidor. La caja compara su reloj con el servidor al sincronizar y bloquea la venta si la diferencia supera 5 minutos, porque la hora es parte del CUDE. La comparación usa `deviceSentAt` del lote contra `serverTime` de la respuesta, nunca la hora de un evento: una venta hecha offline a las 10:00 y enviada a las 14:00 no es desfase.

## Base restaurada

Antes en §5, punto 1 (emparejamiento); ver `dispositivos.md`.

- **Base restaurada sin emparejar de nuevo (decidido el 14 dic 2026).** Si se restaura una copia vieja sobre la caja, la credencial sigue sirviendo y la verificación del emparejamiento no corre. Por eso `syncPush` y `syncPull` devuelven `lastReceivedSeq`, el mayor `localSeq` recibido de la terminal (mismo cálculo, `TerminalProgress`).
  - Tras cada respuesta, en la misma transacción, la caja compara su último `local_seq` (`sqlite_sequence`). Una caja legítima nunca va atrás: el servidor solo conoce lo que ella asignó.
  - Segunda señal: un `CONFLICT` con `LOCAL_SEQ_REUSED` sobre un evento propio. Otro evento ya usó ese `local_seq`; un reenvío legítimo trae el mismo `eventId` y no llega a ese caso. Aunque otro envío del mismo evento lo registre entre las dos lecturas de `identity()`, el servidor compara el `eventId` de lo encontrado por `localSeq` y responde el estado guardado, no un conflicto (revisión del PR #30). Si otro evento ocupa el `localSeq` mientras se aplica, el reintento vuelve a mirar la identidad y responde `LOCAL_SEQ_REUSED` en ese mismo envío. Cubre la copia que vendió sin red más allá del hueco (ya no va atrás) y marca las dos copias si hay dos activas con la misma terminal.
  - Si va atrás, guarda la marca en `sync_state` (`stale_since` con la hora del servidor, `stale_local_seq`, `stale_server_seq`; migración local 8). La marca sobrevive a reinicios y nunca se borra sola.
  - **La venta se bloquea** (`completeSale` responde `STALE_LOCAL_DATA`, como con el reloj): cada venta repetiría un consecutivo DIAN ya impreso. El estado muestra `stale-local-data`, el problema más grave, con el aviso «Esta caja tiene datos restaurados de una copia vieja…».
  - El sync sigue enviando: lo vendido después de restaurar son ventas reales y cobradas. El servidor manda los `local_seq` repetidos a revisión (`SyncConflict`, `LOCAL_SEQ_REUSED`).
  - Salida: soporte enrola la caja como terminal nueva, con base nueva y su propio rango. Antes de borrar la base marcada, no deben quedar eventos `PENDING` o `SENT` por enviar: las ventas hechas tras restaurar llegan al servidor. Lo repetido queda en `SyncConflict` para revisión; en la caja esas filas quedan con `needs_review = 1` y no impiden borrarla.
  - **Desbloqueo por soporte (aprobado el 21 dic 2026; implementado el 24 dic 2026).** Hoy un falso positivo (p. ej. una carrera del servidor como la corregida en la revisión del PR #30) deja la caja sin vender hasta enrolarla como terminal nueva. La marca no se puede quitar sola: una copia de verdad que vendió más allá del hueco tampoco va atrás. Hace falta una decisión humana:
    - **Comando** `app-backend:clear-stale-base --tenant --terminal --operator --reason`, solo para soporte interno (`isStaff`), como `set-tenant-status`. Antes de usarlo, soporte revisa los `SyncConflict` de la terminal y confirma que no hay otra caja activa con la misma terminal (equipo original retirado o copia destruida). El motivo es obligatorio (hasta 500 caracteres). Una caja revocada se rechaza (`DEVICE_REVOKED`): no sincroniza y se empareja de nuevo. Cada uso es una decisión nueva: mueve `staleClearedAt` y guarda quién y por qué (solo el último). La hora es la de la base del plano de control (`now()`), no la del equipo de soporte: un equipo adelantado desbloquearía detecciones posteriores. Volver a emparejar la caja borra el desbloqueo: no se hereda. Código en `libs/backend/tenancy/src/lib/stale-base/`.
    - **Dónde queda:** columnas aditivas en `DeviceRegistration` del plano de control (`staleClearedAt`, `staleClearedBy`, `staleClearReason`; expand, regla 12; migración `20261224120000_stale_base_clearance`). Así no hace falta migrar cientos de bases de clientes, y `DeviceAccessGate` ya lee ese registro en cada sync. **Orden de despliegue:** primero la migración del plano de control y después el backend; un backend nuevo sin las columnas no puede leer `DeviceRegistration` y rechaza el sync de todas las cajas.
    - **Cómo llega a la caja:** `syncPush` y `syncPull` devuelven `staleClearedAt`. La caja lo pide solo si `syncServerInfo` anuncia la capacidad `staleBaseClearance` («Capacidades del servidor», arriba). El servidor lo toma de la misma lectura de `DeviceAccessGate` (`staleClearance`), con su caché de 30 s: la caja lo ve en a lo sumo 30 s más su ciclo.
    - **Qué hace la caja** (`applyStaleClearance`, `libs/pos/sync/src/lib/stale-base.ts`), en la misma transacción que procesa la respuesta, después de aplicar sus resultados y de medir `lastReceivedSeq`:
      - Solo actúa si `staleClearedAt` es posterior a la **última** detección (`stale_last_at`, migración local 13; `stale_since` guarda la primera y no cambia) y si en esa misma respuesta la base ya no va atrás de `lastReceivedSeq`. Sin `lastReceivedSeq` (servidor que no pudo calcularlo) no actúa. Así una detección posterior al desbloqueo nunca se borra, aunque llegue en el push de un ciclo cuyo pull ya trae el desbloqueo (caché de 30 s del servidor).
      - Primera fase: devuelve a `PENDING` las filas en revisión por `LOCAL_SEQ_REUSED`.
      - Segunda fase: borra la marca solo cuando no queda ninguna fila por enviar con ese error, es decir, cuando el servidor ya respondió por todas. Si eran el mismo evento (falso positivo), responde lo guardado y la caja vuelve a vender en ese mismo paso (uno o dos ciclos después del desbloqueo). Si no, las vuelve a mandar a conflicto y la caja se marca con una hora posterior: una copia de verdad que va adelante nunca vende entre el desbloqueo y el reenvío (revisión de `guardian-offline`, 24 dic 2026).
    - **Límite:** si soporte desbloquea una copia de verdad mientras el equipo original sigue vendiendo, las dos repiten consecutivos (regla 6). Por eso el comando exige un motivo y queda registrado quién lo usó.
  - Si falla el cálculo de `lastReceivedSeq`, el servidor responde `null` y la caja no marca nada: el lote ya aplicado no se tumba.
  - El máximo se consulta en cada sync de cada caja: `ProcessedEvent` lo resuelve con su único `(terminalId, localSeq)` y `SyncConflict` con el índice `SyncConflict_terminalId_localSeq_idx` (migración `20261214210000_sync_conflict_terminal_index`).
  - Un evento que declara otra terminal que el lote (`TERMINAL_MISMATCH`) nunca deja un `ProcessedEvent` a nombre de esa terminal, aunque falle guardar el conflicto: contaría como su progreso y bloquearía su venta.
  - Límite: solo se detecta con red. Lo vendido sin red antes de detectarlo ya salió con números repetidos.
  - La caja solo pide `lastReceivedSeq` si el servidor anuncia esa capacidad («Capacidades del servidor», arriba). Contra un backend anterior sigue sincronizando y solo detecta la base restaurada por `LOCAL_SEQ_REUSED`.
