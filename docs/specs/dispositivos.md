# Dispositivos: emparejamiento, credencial y cajas

Parte de la arquitectura (`docs/arquitectura.md`). Texto movido de §5 (puntos 1 a 7; la numeración se conserva) el 22 dic 2026, sin cambiar las decisiones: cada una conserva su fecha.

## Autenticación de la caja

**Autenticación de la caja (decidido el 9 dic 2026).** Es la primera entrega del paso 1: la caja como dispositivo, solo en el camino del sync. El login de app-admin y los permisos por rol están en `permisos.md`.

1. **Emparejamiento.** El comando `npx nx run app-backend:pair-device -- --tenant <slug> --terminal <Terminal.id> --operator <correo>` emite un código de un solo uso.
   - Vale 10 minutos y tiene la forma `XXXX-XXXX` (Crockford base32, 40 bits).
   - Solo lo emite un operador de soporte (`isStaff`) o el dueño activo del comercio, para una terminal activa de un tenant `ACTIVE`.
   - En `DevicePairingCode` solo queda su SHA-256.
   - Solo sirve el último código emitido para cada terminal (decidido el 17 dic 2026): emitir uno vence, en la misma transacción, los que la terminal no ha canjeado. Así un código anterior (mal digitado o repetido) no reemplaza la credencial de una caja recién emparejada. Dos emisiones simultáneas para la misma terminal van en fila: la transacción toma antes un bloqueo por terminal (`pg_advisory_xact_lock`).
   - Dos canjes simultáneos de la misma terminal nunca se pisan. Sin registro, se crea con `create`, no con `upsert`: si otro canje se confirmó antes, la llave única lo rechaza. Con registro (caja revocada que vuelve, o `--replace`), se actualiza solo si la credencial y la revocación siguen como se leyeron. En los dos casos el perdedor recibe `ALREADY_PAIRED` y su código no se gasta.
   - Si la terminal ya tiene una caja, el comando exige `--replace`. Al canjear el código nuevo, la credencial anterior deja de servir.
   - `--replace` es solo para una caja que perdió su credencial y conserva su base local. Una caja que perdió su base se enrola como terminal nueva (`protocolo-sync.md`, «Caja que pierde su base local»): con el mismo `terminalId` reiniciaría `local_seq` y los consecutivos.
   - Esa regla se hace cumplir (decidido el 11 dic 2026): un código de `--replace` solo se canjea si la caja presenta la terminal de su base local (`terminal_config`). Sin base local, el código se rechaza sin gastarlo y la caja original conserva su credencial.
   - Además, la base local no puede ir atrás de lo que el servidor ya recibió (decidido el 14 dic 2026). Al emparejar con `terminalId`, la caja envía `lastLocalSeq`, su último `local_seq`, leído de `sqlite_sequence`. El servidor lo compara con el mayor `ProcessedEvent.localSeq` de esa terminal. Si va atrás, es una copia vieja o un disco clonado: reusaría `local_seq` y consecutivos DIAN ya impresos (regla 6). Se rechaza con `LOCAL_DATA_STALE`, sin gastar el código, y la caja muestra «Esta caja tiene una copia vieja de sus datos…». Soporte la enrola como terminal nueva.
     - Comparar `local_seq` basta: cada venta toma su consecutivo y escribe su evento en la misma transacción (regla 4).
     - No detecta ventas que la caja original nunca envió, ni un cliente modificado que declare otro número. Protege contra errores de operación, no contra un cliente malicioso.
     - Una caja de una versión anterior no envía `lastLocalSeq`: pasa sin esa verificación y queda un aviso en el log (regla 12). Cuando todas lo envíen, se vuelve obligatorio (contract).
     - El servidor cuenta lo que tiene en `ProcessedEvent` y en `SyncConflict` de esa terminal, salvo los `TERMINAL_MISMATCH`: guardan la terminal que declaró otra caja.
     - La caja solo envía `lastLocalSeq` si el servidor anuncia `pairingLastLocalSeq` (`protocolo-sync.md`, «Capacidades del servidor»). Contra un backend anterior se empareja sin esa verificación.
     - Límites conocidos:
       - Verificar y canjear no es atómico: van en dos bases. Un clon con el mismo `local_seq` que la caja original, durante un `--replace` con la original aún activa, podría pasar. Requiere un error de operación; se acepta.
   - **Base restaurada sin emparejar de nuevo (decidido el 14 dic 2026):** en `protocolo-sync.md`, «Base restaurada».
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
5. **Venta.** La venta nunca pide token ni red (regla 1). El cajero entra con su PIN local (`User.pinHash`; ver `permisos.md`, «Usuarios con PIN en la caja»).
   - Si el token falta o el servidor lo rechaza, los eventos quedan en el outbox y se reenvían. Es un error de tipo `auth`: no marca la caja offline.
   - Si el servidor rechaza el secreto (`DEVICE_AUTH_FAILED`), hay que emparejar la caja de nuevo, sin perder nada del outbox. La credencial no se borra: queda como respaldo (decidido el 16 dic 2026).
     - **Por qué.** Un backend mal configurado (otro plano de control, una copia vieja de `DeviceRegistration`, un `revokedAt` puesto por error) rechazaría a todas las cajas a la vez. Si cada una borrara su secreto, al corregir el servidor habría que emparejar a mano cientos de cajas.
     - `DeviceCredentialStore` tiene dos espacios: la activa y la rechazada. `reject()` aparta la activa; `save()` (emparejar de nuevo) guarda la nueva y luego descarta la rechazada. Cada almacén corre sus operaciones de a una, y apartar y restaurar solo actúan si el secreto sigue siendo el esperado: un emparejamiento simultáneo nunca pierde su credencial ni queda pisado por la vieja. Las dos van con el mismo cifrado (regla 13): en escritorio, `device.cred` y `device.cred.rejected` con `safeStorage`; en Android, dos claves del Keystore.
     - Sin credencial activa, `SyncRunner` prueba `deviceToken` con la rechazada cada 5 minutos durante la primera hora y luego cada 30 minutos, sin límite; al arrancar, enseguida. Solo si hay red y si es de la terminal de la base local (`terminal_config`). Sin base enrolada no se prueba: una caja que perdió su base se enrola como terminal nueva (`protocolo-sync.md`). Si el servidor la acepta, vuelve a ser la activa y el outbox sale solo.
     - El servidor no cambia: sigue respondiendo un solo `DEVICE_AUTH_FAILED`. Distinguir revocada de desconocida revelaría si el dispositivo existe, y un backend mal configurado tampoco sabría cuál dar.
     - Una caja revocada de verdad sigue preguntando cada 30 minutos y siempre recibe un no. Rehabilitarla o un `--replace` cambian el hash en el servidor, así que el secreto viejo ya no vuelve a servir.
     - El caché del sync no guarda el estado de revocada (punto 7): una caja que el servidor vuelve a aceptar, o que se empareja de nuevo, sincroniza en el ciclo siguiente.
   - **Ventas idempotentes (decidido el 16 dic 2026).** Si la pantalla pierde la respuesta después del COMMIT (WebView recargado, ventana reiniciada, app cerrada por Android), un reintento no puede crear otra venta con otro consecutivo DIAN: las ventas no se borran (regla 2).
     - Quien cobra genera el `saleId` (UUIDv7, regla 3) **antes** de cobrar y lo pasa a `completeSale` (`libs/pos/feature-sale`). Un id que no sea UUIDv7 se rechaza con `INVALID_INPUT`.
     - `completeSale` busca primero ese `saleId`, antes de los chequeos de reloj, base vieja y permisos: una venta que ya existe es un hecho.
       - Si existe con el mismo pedido (cajero, líneas por variante y cantidad decimal en el mismo orden, medio de pago y valor recibido), la devuelve con `replayed: true` sin consumir consecutivo ni escribir evento.
       - Si existe con otro pedido, falla con `SALE_ID_CONFLICT` y no escribe nada.
     - `findCompletedSale(db, saleId)` consulta, sin escribir, si un cobro se confirmó. La comparación del reintento usa `sale`, `sale_line` y `sale_payment`, sin migración; la marca del cobro en curso (abajo) usa la migración local 12.
     - **Contrato de la pantalla de venta** (aún no existe; vale para escritorio y Android). Las funciones están en `libs/pos/feature-sale/src/lib/pending-sale.ts`. Revisado el 22 dic 2026 (revisión del PR #35): antes se guardaba solo el `saleId` y un cobro que no aparecía se daba por no ocurrido, lo que cobraba dos veces si la base había cambiado.
       - En cada intento de cobro (también al reintentar), en este orden:
         1. `beginCharge(db, input)`: escribe en su propia transacción una marca local «cobro iniciado» (`pending_charge`, migración local 12; no viaja por sync) con un token nuevo del intento (`attemptId`), que reemplaza el del intento anterior. Devuelve el `PendingSale` `{ input, attemptId }`.
         2. Guarda ese `PendingSale` en `localStorage`: el `CompleteSaleInput` **completo**, no solo el `saleId`, y el token. Un reintento debe pedir exactamente lo mismo: si la pantalla rearma el carrito (otro orden, líneas fusionadas), recibe `SALE_ID_CONFLICT`.
         3. Llama a `completeSale(db, ctx, input)`. Al cerrar la venta, borra la marca en la misma transacción.
         4. Al mostrar el resultado, borra el cobro de `localStorage`. Si `completeSale` falló y el cobro no se va a reintentar (pago insuficiente y el cajero cambia el carrito), llama a `abandonCharge(db, saleId)` **después** de borrar `localStorage`: al revés, un cierre entre los dos pasos dejaría un cobro guardado sin marca y daría un «desconocido» en falso.
       - El orden importa. Si la marca se escribiera después de `localStorage`, un cierre entre los dos pasos daría un falso «desconocido» en el primer intento. En un reintento, un cierre entre la marca nueva y `localStorage` deja guardado el token anterior y también da «desconocido»: el lado seguro. Una marca sin cobro en `localStorage` no estorba: `beginCharge` borra las de más de 7 días.
       - Al arrancar, si hay un cobro en `localStorage`, la pantalla llama a `resolvePendingSale(db, guardado)`, que no escribe nada y lee la venta, la marca de base vieja y la marca del cobro en una sola transacción (un `completeSale` que cerrara entre dos lecturas daría un «desconocido» en falso):
         - `CONFIRMED`: la venta está. Muestra su número, total y cambio.
         - `NOT_FOUND`: la venta no está y la marca tiene el token guardado: el último intento no ocurrió en esta base. Se reintenta con el `input` guardado y el mismo `saleId`, empezando otra vez por `beginCharge`.
         - `UNKNOWN`: no se sabe. La venta pudo quedar en una base que ya no está y estar en el servidor. La pantalla pide consultar a soporte antes de cobrar otra vez en esta caja o en otra. Motivos:
           - `STALE_LOCAL_DATA`: la caja está marcada como base vieja.
           - `NOT_STARTED_IN_THIS_DATABASE`: la base no tiene la marca, o la tiene con el token de otro intento, así que no es la misma base del último intento: base nueva, caja re-enrolada con base limpia o respaldo restaurado. La marca se escribe antes de cada intento, así que un respaldo de cualquier hora anterior no tiene la del último, aunque se haya tomado entre dos intentos (revisión de guardian-offline: sin el token, la marca de un intento fallido de la noche anterior servía para el reintento de la mañana).
           - `INVALID_PENDING_SALE`: lo guardado no se puede leer.
       - Límite: un respaldo tomado justo entre el último `beginCharge` y su COMMIT (milisegundos) trae la marca sin la venta y da `NOT_FOUND`. Si la venta sí quedó en la base perdida y llegó al servidor, el reintento llega como `SALE_ID_EXISTS` y va a revisión (`protocolo-sync.md`, «Venta que ya existe»).
       - Opciones descartadas: un id de la base no detecta un respaldo restaurado, porque el respaldo trae el mismo id. La marca de `local_seq` del outbox tomada antes de cobrar tampoco: un respaldo hecho después del último evento previo al cobro tiene la misma marca.
       - Con `replayed: true` muestra el total y el cambio que devuelve `completeSale`, nunca los de su carrito: entre los dos intentos pudo llegar un precio nuevo.
       - `SALE_ID_CONFLICT` significa que la venta original existe con otro contenido. La pantalla la muestra con `findCompletedSale` y nunca genera otro `saleId` por su cuenta: lo que falte se cobra como venta nueva solo si el cajero lo decide.
       - El puente de venta (IPC en Electron, `window` en Android), cuando exista, lleva el `saleId`.
     - Pendiente para la fase de hardware y fiscal: si una venta `replayed` reimprime el tiquete y cómo se marca la copia.

6. **Sync en la caja de escritorio (decidido el 11 dic 2026).** El proceso principal de Electron abre la base local cifrada y corre `SyncRunner` (`libs/pos/sync`) en segundo plano. Cada 15 s mide el reloj y, si la caja está emparejada, vacía el outbox y pide los cambios de `syncPull`. El primer pull enrola la caja; vende cuando termina la primera descarga completa (`protocolo-sync.md`, «`syncPull`»). Nunca bloquea una venta.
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
