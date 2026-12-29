# Turnos de caja: apertura, cierre y arqueo

Parte del módulo «Caja y turnos» del MVP (`docs/arquitectura.md` §7). Aprobado el 29 dic 2026, como excepción pedida a la regla de no construir módulos de negocio antes de cerrar las pruebas de concepto.

Código: `libs/pos/feature-sale/src/lib/cash-shift.ts` (lógica y puente), `libs/backend/feature-sync/src/lib/handlers/cash-shift.handlers.ts` (servidor) y `apps/app-pos/src/app/pages/shift/` (pantalla `/turno`).

## 1. Reglas

1. **Un solo turno abierto por caja.** Lo exige también un índice único en la base local. Se abre con PIN, permiso `open CashShift` y la base de efectivo. Todo funciona sin red.
2. **El turno es de quien lo abre.** Vende en él quien puede cerrarlo (`close CashShift` con `openedBy` = el dueño): el propio cajero, un supervisor o un administrador. Otro cajero no: se cierra y abre el suyo (`SHIFT_OF_ANOTHER_CASHIER`).
3. **Sin turno no se vende** (`SHIFT_REQUIRED`), salvo dos casos que siguen como antes, con `shiftId` vacío:
   - la caja aún no maneja turnos (§3);
   - la caja no ha recibido usuarios, así que nadie podría abrir uno.
4. **Conteo a ciegas.** La pantalla pide lo contado sin mostrar lo vendido ni lo esperado; el puente tampoco los entrega (`ShiftState`). Aparecen al cerrar.
5. **Una diferencia no impide cerrar.** Queda registrada, con una nota opcional.
6. **Un turno cerrado no se reabre ni se corrige** (regla 2). Los disparadores de la base local solo permiten el paso de abierto a cerrado.

## 2. Arqueo

- Se cuentan los medios de pago activos, los que tuvieron ventas en el turno aunque se hayan desactivado, y el que lleva la base. Todos son obligatorios: 0 si no hubo.
- **Esperado** = suma de `sale_payment.amount` de las ventas del turno. En efectivo se suma la base. `amount` ya descuenta el vuelto. **Diferencia** = contado − esperado.
- La base se suma a un solo medio en efectivo, el que se eligió al abrir (`cash_method_id`). Sin ningún medio en efectivo, solo se puede abrir con base 0.
- Lo esperado se calcula en la misma transacción que cierra: ninguna venta entra al turno después.
- El efectivo se puede contar por billetes y monedas. Se guardan, y su suma debe ser igual a lo contado.
- Una apertura del cajón sin venta queda en el turno abierto, si lo hay (docs/specs/hardware.md §6).

## 3. Sincronización

- Eventos `ShiftOpened` y `ShiftClosed` (agregado `CashShift`), con la capacidad `cashShifts` (docs/specs/protocolo-sync.md, «Capacidades del servidor»). La migración local 18 crea `cash_shift` y `cash_shift_count`, y agrega `shift_id` a `sale` y `drawer_opening`. El servidor ya tenía las tablas `CashShift` y `CashShiftCount`.
- **Activación.** La primera vez que el servidor anuncia `cashShifts`, la caja guarda `sync_state.cash_shifts_since` y empieza a exigir turno. No se desactiva después. Puede ocurrir a mitad del día: la siguiente venta pide abrir un turno.
- **Orden de llegada.** Una venta o un cierre que llega antes que su `ShiftOpened` queda `FAILED` (`MISSING_DEPENDENCY`) y se reintenta.
- El servidor guarda lo que calculó la caja. No revisa permisos ni recalcula el arqueo: el turno ya ocurrió. Rechaza (`REJECTED`) un segundo cierre del mismo turno y el cierre desde otra terminal.

**Despliegue:** no hay migración del servidor. El backend y las cajas pueden ir en cualquier orden.

**No revertir el backend a una versión sin turnos por más de 24 horas.** Con los turnos ya activos, la caja retiene `ShiftOpened`, pero las ventas de ese turno se envían, quedan `MISSING_DEPENDENCY` y a las 24 horas del primer intento pasan a `REJECTED` (`DEPENDENCY_TIMEOUT`). La caja no las reenvía: habría que recuperarlas de `SyncRejection`.

## 4. Pantalla

`/turno` en app-pos, en escritorio y en Android, con un enlace provisional. Los montos se escriben en pesos con punto de miles y coma decimal; `100.50` se rechaza en vez de adivinar.

## 5. Fuera de esta entrega

- **Entradas y salidas de efectivo.** Mientras no existan, un retiro o un gasto aparece como faltante en el arqueo.
- El reporte de turnos en app-admin y la impresión del cierre.
- Devoluciones: cuando existan, restan de lo esperado.
