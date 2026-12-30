# Turnos de caja: apertura, cierre, arqueo y movimientos de efectivo

Parte del módulo «Caja y turnos» del MVP (`docs/arquitectura.md` §7). Aprobado el 29 dic 2026, como excepción pedida a la regla de no construir módulos de negocio antes de cerrar las pruebas de concepto.

Código: `libs/pos/feature-sale/src/lib/cash-shift.ts` (lógica y puente) y `cash-movement.ts` (entradas y salidas), `libs/backend/feature-sync/src/lib/handlers/cash-shift.handlers.ts` y `cash-movement-recorded.handler.ts` (servidor), `apps/app-pos/src/app/pages/shift/` (pantalla `/turno`) y `pages/cash-movement/` (pantalla `/efectivo`).

## 1. Reglas

1. **Un solo turno abierto por caja.** Lo exige también un índice único en la base local. Se abre con PIN, permisos `open` y `close CashShift` sobre el turno propio, y la base de efectivo. Todo funciona sin red. La apertura exige lo mismo que la venta: primera descarga completa, base que no sea una copia vieja y reloj verificado. El cierre no lo exige, para que el arqueo no quede atrapado; con el reloj mal, la hora de cierre puede quedar antes que la de apertura.
2. **El turno es de quien lo abre.** Vende en él quien puede cerrarlo (`close CashShift` con `openedBy` = el dueño): el propio cajero, un supervisor o un administrador. Otro cajero no (`SHIFT_OF_ANOTHER_CASHIER`): se cierra ese turno y abre el suyo.
   - **Quién lo cierra:** su dueño, un supervisor o un administrador. Si el dueño ya no puede entrar a la caja (desactivado, sin rol en la sucursal o sin PIN), también cualquiera que pueda cerrar un turno propio, con nota obligatoria (`NOTES_REQUIRED`). Queda como `closedBy`. Decidido el 30 dic 2026.
   - Si el dueño solo se fue sin cerrar, hace falta un supervisor o un administrador. **Cada caja necesita al menos uno con PIN**; sin él, no vende hasta que vuelva el dueño.
   - **Todo rol que vende necesita `open` y `close CashShift`** sobre lo propio. Un rol con solo `create Sale` deja de vender al activarse los turnos.
3. **Sin turno no se vende** (`SHIFT_REQUIRED`), salvo dos casos que siguen como antes, con `shiftId` vacío:
   - la caja aún no maneja turnos (§4);
   - la caja no ha recibido usuarios, así que nadie podría abrir uno.
4. **Conteo a ciegas.** La pantalla pide lo contado sin mostrar lo vendido ni lo esperado; el puente tampoco los entrega (`ShiftState`). Aparecen al cerrar.
5. **Una diferencia no impide cerrar.** Queda registrada, con una nota opcional.
6. **Un turno cerrado no se reabre ni se corrige** (regla 2). Los disparadores de la base local solo permiten el paso de abierto a cerrado.

## 2. Arqueo

- Se cuentan los medios de pago activos, los que tuvieron ventas en el turno aunque se hayan desactivado, y el que lleva la base. Todos son obligatorios: 0 si no hubo.
- **Esperado** = suma de `sale_payment.amount` de las ventas del turno. En efectivo se suman la base y las entradas, y se restan las salidas (§3). `amount` ya descuenta el vuelto. **Diferencia** = contado − esperado.
- La base se suma a un solo medio en efectivo, el que se eligió al abrir (`cash_method_id`). Sin ningún medio en efectivo, solo se puede abrir con base 0.
- Lo esperado se calcula en la misma transacción que cierra: ninguna venta entra al turno después.
- El efectivo se puede contar por billetes y monedas. Se guardan, y su suma debe ser igual a lo contado.
- Una apertura del cajón sin venta queda en el turno abierto, si lo hay (docs/specs/hardware.md §6).

## 3. Entradas y salidas de efectivo

Aprobado el 30 dic 2026.

1. **Exigen turno abierto** y el PIN de quien las registra, con `create CashMovement`. Un cajero solo mueve efectivo en su propio turno; un supervisor o un administrador, en cualquiera. Todo funciona sin red.
2. **El cajero registra salidas sin un supervisor.** Exigirlo dejaría a una tienda de una sola persona sin poder pagar a un proveedor. Riesgo aceptado: una salida falsa puede tapar un faltante; el control es el registro, con nombre, hora y motivo. Más adelante puede haber un tope que pida autorización (`CashMovement.authorizedBy` ya existe).
3. **Motivos** (`CASH_MOVEMENT_REASONS` en `shared-contracts`). Entrada: sencillo, corrección, otro. Salida: pago a proveedor, gasto, retiro, corrección, otro. La nota es obligatoria, salvo en sencillo y retiro.
4. **No se editan ni se borran** (regla 2). Un error se corrige con el movimiento contrario y el motivo «corrección».
5. **Una salida mayor que el efectivo esperado se registra igual, sin aviso.** Avisar revelaría lo esperado, y el conteo es a ciegas. Lo esperado puede quedar negativo.
6. **Primero se guarda y después se abre el cajón**, si la caja tiene uno. El movimiento es el registro de esa apertura: no crea además un `DrawerOpened`. Si el cajón falla, el movimiento queda y la pantalla lo dice.
7. **Un reintento no lo duplica.** La pantalla genera el `movementId` antes de enviar y lo conserva hasta saber que se guardó. El mismo id con otros datos responde `ALREADY_RECORDED`. Si la pantalla se recarga justo en ese momento, el id se pierde.
8. Se suman al medio en efectivo que lleva la base. Un turno abierto sin medio en efectivo no admite movimientos.
9. Al cerrar, la pantalla muestra el total de entradas y de salidas; antes no.

## 4. Sincronización

- Eventos `ShiftOpened` y `ShiftClosed` (agregado `CashShift`), con la capacidad `cashShifts` (docs/specs/protocolo-sync.md, «Capacidades del servidor»). La migración local 18 crea `cash_shift` y `cash_shift_count`, y agrega `shift_id` a `sale` y `drawer_opening`. El servidor ya tenía las tablas `CashShift` y `CashShiftCount`.
- **Activación.** La primera vez que el servidor anuncia `cashShifts`, la caja guarda `sync_state.cash_shifts_since` y empieza a exigir turno. No se desactiva después. Puede ocurrir a mitad del día: la siguiente venta pide abrir un turno.
- **Orden de llegada.** Una venta o un cierre que llega antes que su `ShiftOpened` queda `FAILED` (`MISSING_DEPENDENCY`) y se reintenta.
- **Turno que no se aplicó (decidido el 30 dic 2026).** Una venta o una apertura del cajón no se pierde por su turno: el servidor la guarda con `shiftId` nulo y deja en `SyncConflict` una incidencia `TURNO` con el sobre original y el turno declarado. Lo hace enseguida si la apertura del turno ya consta como rechazada o en conflicto (una réplica anterior del backend, una base restaurada), y si no, a las 24 horas del primer intento. Si además falta otra cosa (un producto, un medio de pago), sigue la regla general. El `ShiftClosed` de ese turno sí termina en `SyncRejection`: no hay turno que cerrar.
- El servidor guarda lo que calculó la caja. No revisa permisos ni recalcula el arqueo: el turno ya ocurrió. Rechaza (`REJECTED`) un segundo cierre del mismo turno y el cierre desde otra terminal.

- **Movimientos de efectivo:** evento `CashMovementRecorded` (agregado `CashMovement`), con la capacidad `cashMovements`; la caja lo retiene hasta que el servidor la anuncie. Migración local 19 (`cash_movement`), sin migración del servidor. En `CashMovement.reason` queda el código y, si hay nota, `CÓDIGO: nota`. Si su turno no se aplicó, sigue la misma regla que la venta: queda sin turno y con incidencia.

**Despliegue:**

1. Los turnos no agregan migración del servidor, pero este backend incluye las aperturas del cajón: antes va la oleada `20261228120000_drawer_openings` (docs/specs/hardware.md §6).
2. Antes de desplegar, revisar en cada comercio que los roles que venden tengan `open` y `close CashShift`. Los de sistema los traen en `SYSTEM_ROLES`, pero `invite-user` no actualiza un rol que ya existe.
3. Backend y cajas, en cualquier orden. Si conviven réplicas con y sin turnos, una apertura que caiga en la anterior queda `REJECTED`: sus ventas se aplican sin turno y ese arqueo no llega al servidor. Conviene que el relevo sea corto.
4. Para los movimientos de efectivo conviene el backend primero: uno anterior rechaza el cierre de un turno con efectivo esperado negativo (`INVALID_PAYLOAD`).

**Reversión:**

- **Backend: no más de 24 horas en una versión sin turnos.** Basta un latido contra el backend nuevo para activar los turnos en la caja, y no se desactivan. Con el backend anterior la caja retiene `ShiftOpened`, pero envía las ventas y las aperturas del cajón de ese turno. Ese backend no sabe aplicarlas sin turno: quedan `MISSING_DEPENDENCY` y a las 24 horas del primer intento pasan a `REJECTED` (`DEPENDENCY_TIMEOUT`). La caja no las reenvía: habría que recuperarlas de `SyncRejection`.
- **App de la caja: no se puede volver a una versión anterior.** Una que no conoce la migración local 18 no abre la base.

## 5. Pantalla

`/turno` y `/efectivo` en app-pos, en escritorio y en Android, con enlaces provisionales. En Android los movimientos no abren el cajón: aún no maneja impresoras. Los montos se escriben en pesos con punto de miles y coma decimal; `100.50` se rechaza en vez de adivinar.

## 6. Fuera de esta entrega

- El comprobante impreso de una entrada o salida, y el soporte tributario de los pagos a proveedores.
- Un tope de salida que pida supervisor.
- El reporte de turnos en app-admin y la impresión del cierre.
- Devoluciones: cuando existan, restan de lo esperado.
