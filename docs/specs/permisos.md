# Permisos: personas, roles y PIN

Parte de la arquitectura (`docs/arquitectura.md`). Texto movido de §5 el 22 dic 2026, sin cambiar las decisiones: cada una conserva su fecha.

## Login de app-admin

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
   - La recuperación cuenta como rotar ahora el token presentado (`revokedAt = now`): otra pestaña que llegue con él dentro de los 15 s recibe «recién rotado» y reintenta con la cookie nueva, en lugar de anular el sucesor de la primera y cerrar la sesión si las respuestas llegan en desorden (corregido el 23 dic 2026, revisión del PR #43).
   - Solo se recupera si el token presentado se rotó hace menos de 24 horas (`RECOVERY_WINDOW_MS`, desde su última rotación o recuperación); pasado eso, presentarlo revoca la familia y hay que ingresar de nuevo. Una respuesta perdida se reintenta en segundos o al volver a abrir app-admin (corregido el 23 dic 2026, revisión del PR #43).
   - Un robo se sigue detectando, un paso después: si una copia del token viejo se adelanta al dueño, el dueño presenta luego su sucesor anulado y se revoca la familia. Hasta entonces la copia sigue la sesión: puede recuperar durante 24 horas desde la rotación y, una vez recuperó, sigue con su propio sucesor mientras el dueño no vuelva (hasta que venza la sesión). Recuperar y rotar el mismo sucesor a la vez no se pisa: gana uno (`reissueRefreshToken` y `rotateRefreshToken` toman la misma fila).
   - `POST /api/auth/logout` revoca la familia y borra la cookie.
7. **Defensas.** Límite de intentos por IP con `@nestjs/throttler`: 10 por minuto para ingresar y activar, 60 para refrescar. Las rutas de `/api/auth` solo aceptan `application/json`, que un formulario de otro sitio no puede enviar sin preflight de CORS. CORS solo para `ADMIN_ORIGINS`, con credenciales. `TRUST_PROXY_HOPS` dice cuántos proxies de confianza hay delante, para que el límite use la IP real.
8. **app-admin.** `AuthService` recupera la sesión con la cookie al abrir, refresca un minuto antes de que venza el token y es la sesión del header. `authGuard` protege el layout; `/ingresar`, `/ingresar/comercio` y `/activar` son públicas. Un interceptor pone el token en `/api/*` y, ante un 401, refresca una vez y repite. En desarrollo, el proxy de Angular manda `/api` a app-backend: mismo origen, sin CORS.

Al navegador solo le llega `{ code }` (`INVALID_CREDENTIALS`, `NO_TENANT_ACCESS`, `INVALID_SESSION`, `ACTIVATION_INVALID`, `WEAK_PASSWORD`, `TOO_MANY_REQUESTS`). El motivo queda en el log del servidor, sin contraseñas ni tokens.

Pendientes de esta entrega:

- Recuperar la contraseña por correo (hoy: `invite-user` de nuevo no sirve si ya tiene contraseña; soporte la reinicia). Requiere un proveedor de correo.
- Límite de intentos por correo, además de por IP, y contadores compartidos entre réplicas (hoy viven en memoria de cada réplica).
- MFA (`PlatformUser.mfaSecret` ya existe).
- Pantalla para invitar personas desde app-admin, encima de la misma lógica de `invite-user`.

## Permisos por rol

**Permisos por rol (decidido el 11 dic 2026).** Tercera entrega del paso 1. CASL con las reglas como datos en `Role.rules`.

1. **`libs/shared/authz`** (agnóstica: backend, app-admin y, más adelante, la caja sin red). Define las acciones (CRUD más `void`, `refund`, `discount`, `open`, `close`), los temas (nombres de modelos del tenant, más `Report` y `all`) y los roles de sistema del MVP (`docs/arquitectura.md` §7):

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

**Permiso `Printer` (28 dic 2026).** `update Printer` deja cambiar las impresoras de la caja con PIN; lo tienen el administrador y el supervisor (`hardware.md` §5).

Pendientes: permisos de cada módulo de negocio al construirlo; roles personalizados en pantalla (fase 2). Las reglas ya llegan a la caja sin red, con el PIN (abajo).

## Usuarios con PIN en la caja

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
