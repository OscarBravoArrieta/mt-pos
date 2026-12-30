# Hardware de la caja: impresión ESC/POS

Parte de la arquitectura (`docs/arquitectura.md` §3, «Hardware»). Resultados de la prueba de concepto en `docs/pruebas-de-concepto/hardware.md`. Código en `libs/pos/hardware` (`platform:agnostic`).

## 1. Dónde viven los bytes

- Regla 11: los bytes ESC/POS se generan en `libs/pos/hardware` (`EscPosBuilder`, `renderReceipt`). Cada envoltorio (Electron, Android) solo los envía por su `PrinterTransport`. Angular habla con `HardwarePort`, nunca con el dispositivo.
- La impresión va después de confirmar la transacción de la venta y fuera de ella. Ningún estado de la venta depende de que el tiquete salga; si no sale, se reimprime desde la venta guardada.

## 2. Perfil de impresora

`PrinterProfile` reúne lo que cambia de un equipo a otro y afecta los bytes. Los perfiles de los equipos certificados (lista corta, §3 de la arquitectura) se agregan al probarlos con equipos reales.

| Campo           | Qué define                                                                       |
| --------------- | -------------------------------------------------------------------------------- |
| `paperWidthMm`  | 58 u 80                                                                          |
| `charsPerLine`  | Columnas con la fuente A (58 mm: 32; 80 mm: 48 o 42)                             |
| `printableDots` | Ancho imprimible en puntos (a 203 dpi: 384 en 58 mm, 576 en 80 mm)               |
| `codePage`      | Página de códigos (`cp858`, `cp1252`) y su número en `ESC t` según el fabricante |
| `qr`            | `native`, `raster` o `none` (§3)                                                 |
| `cut`           | `partial`, `full` o `none`                                                       |
| `drawer`        | Pin y tiempos del pulso del cajón                                                |

Perfiles genéricos (compatibles con Epson): `generic-80mm`, `generic-58mm`, y sus variantes con el QR en imagen `generic-80mm-raster-qr` y `generic-58mm-raster-qr`. Se eligen en la pantalla de impresoras (§5).

## 3. QR fiscal: nativo o en imagen

Decidido el 26 dic 2026.

- **Una sola API.** `EscPosBuilder.qr(data, { moduleSize, errorCorrection })` elige el comando según `profile.qr`. La plantilla del tiquete no sabe cuál se usa.
- **Validaciones comunes.** Solo ASCII imprimible, no vacío, tope de la versión 40 según la corrección (L 2.953, M 2.331, Q 1.663 y H 1.273 bytes) y módulo entre 1 y 16. Corrección por defecto: M. El tope se valida antes de elegir el modo: con `GS ( k` la impresora no imprime un contenido que excede la versión 40, y no avisa.
- **`native`.** QR modelo 2 con `GS ( k`: modelo, tamaño del módulo, corrección, guardar datos e imprimir. La longitud va en dos bytes.
- **`raster`**, para impresoras sin `GS ( k`:
  - La matriz de módulos la calcula **`qrcode-generator` 2.0.4** (MIT, sin dependencias, versión automática, modo byte). La librería solo da la matriz; la imagen y los bytes se arman en `raster-qr.ts` y `escpos.ts`.
  - Se dibuja con zona blanca de 4 módulos por lado y cada módulo en N×N puntos.
  - La imagen tiene el ancho imprimible completo (`printableDots`) y el QR va centrado dentro de ella. Así no se depende de que la impresora aplique `ESC a` a las imágenes, cosa que no todas hacen.
  - Si el QR no cabe con el módulo pedido, el módulo se reduce. El mínimo es 2 puntos (0,25 mm a 203 dpi): con 1 punto los lectores de celular fallan con frecuencia. Si no cabe ni así, o si el contenido excede la versión 40, `qr()` lanza `EscPosError`.
  - Se imprime con `GS v 0` en modo normal (m = 0), el comando de imagen que aceptan casi todas las impresoras compatibles. `GS ( L` es menos común en equipos económicos.
  - La imagen va en franjas de hasta 128 filas (`RASTER_BAND_ROWS`), cada una con su cabecera `GS v 0`, para no llenar el búfer de impresoras pequeñas.
  - Tamaño típico del QR de consulta de la DIAN (URL con un CUDE de 96 caracteres): 384 × 244 puntos y 11,7 KB en 58 mm; 576 × 366 puntos y 26,4 KB en 80 mm. Queda lejos del tope de 1 MB por trabajo del puente IPC.
- **`none`.** `qr()` falla. El tiquete sin QR se imprime igual; con QR no se puede imprimir en esa impresora.
- **Un error del QR no puede dejar la venta sin tiquete ni cajón.** `renderReceipt` lanza `EscPosError` si el QR no se puede imprimir, y con eso el tiquete no sale. Cuando la impresión se conecte al cobro, el render y el envío van en un `try` aparte del commit de la venta. El cajón se abre aparte con `drawerPulseBytes` (§4), así que un fallo del render no lo afecta; el tiquete se reimprime desde la venta guardada. Hoy solo las pruebas y las herramientas llaman a `renderReceipt`. Hallazgo de `guardian-offline` del 26 dic 2026.
- **Tamaño del módulo en el tiquete.** `renderReceipt` pide 4 puntos en 58 mm y 6 en 80 mm, en los dos modos.

**Pruebas.** El decodificador de `src/testing` reconoce `GS v 0` y une las franjas en una imagen (`rasterImages`). Las pruebas verifican:

- los bytes de la cabecera según la referencia de Epson;
- la partición en franjas;
- que cada punto de la imagen coincida con la matriz, con la zona blanca y el centrado;
- la reducción del módulo y los errores;
- que el tiquete con QR en imagen sea, línea por línea, igual al de QR nativo.

La prueba de humo de Electron imprime en una impresora virtual con `generic-58mm-raster-qr` y compara la imagen recibida con la esperada.

**Pendiente con los equipos de la lista corta.** Confirmar `printableDots` de cada modelo, que acepte `GS v 0` en franjas de 128 filas, y que el QR impreso se lea con la app de la DIAN y con celulares de gama baja.

## 4. Cola de impresión

Aprobado el 28 dic 2026. `PrintQueue` (`libs/pos/hardware`) guarda cada trabajo en `print_job`, en la base local, y sobrevive a un cierre de la caja. Es `platform:agnostic`: hoy la usa el escritorio, y Android la usará cuando tenga su `PrinterTransport`.

1. **Se encola después de la venta, no dentro de ella.** Primero se confirma la venta; el trabajo se guarda en otra transacción. Un fallo al armar el tiquete no tumba la venta. Si la caja se apaga entre las dos, se reimprime desde la venta.
2. **Solo se reintenta lo que seguro no imprimió** (`offline`, `timeout`): a los 2 s, duplicando la espera hasta 1 minuto. Un trabajo nuevo prueba la impresora enseguida.
3. **Un resultado dudoso lo decide el cajero.** `uncertain`, un error sin tipo o un cierre a mitad del envío dejan el trabajo por revisar y no se repite solo. Para saberlo, `sending_at` se guarda antes de enviar. Lo mismo pasa si la base falla justo al guardar el resultado.
4. **A los 10 minutos se deja de intentar.** Al prender la impresora no salen de golpe los tiquetes de toda la mañana. El plazo cuenta desde que se encoló, también con la caja cerrada. El cajero puede reimprimir (`retry`), y el plazo empieza de nuevo (`requested_at`); la hora original no cambia.
5. **El pulso del cajón nunca se encola.** Se envía una sola vez con `HardwarePort.print`. Un reintento tardío abriría el cajón sin nadie al frente. Por eso `renderReceipt` ya no tiene la opción `openDrawer`. Si la impresora está ocupada con otro trabajo, el pulso espera a que termine o venza (10 s).
6. **Orden por impresora, un trabajo a la vez.** Una impresora caída no frena a las demás. El orden es el de llegada (`rowid`), no la hora: el reloj puede retroceder.
7. **Limpieza una vez al día:** los impresos se borran a los 7 días y los fallidos a los 30. El tiquete puede traer datos del comprador.

**Estados.** El `CHECK` de `print_job.status` no se amplía, porque obligaría a reconstruir la tabla:

| Estado    | `last_error_kind`      | Significa                                                     |
| --------- | ---------------------- | ------------------------------------------------------------- |
| `PENDING` | vacío o el del intento | en fila, o esperando el siguiente intento                     |
| `PRINTED` | vacío                  | entregado a la impresora (con TCP no confirma el papel)       |
| `FAILED`  | `uncertain`            | por revisar: pudo haber salido                                |
| `FAILED`  | otro                   | no salió: venció el plazo, o la impresora no está configurada |

**Datos.** Las migraciones locales 14 y 16 solo agregan columnas. `label` lleva el número del tiquete, para que el cajero lo reconozca: hasta 40 caracteres y nunca datos del comprador. Los bytes se guardan en hexadecimal, porque el puerto `LocalDatabase` no pasa BLOB. El detalle de los errores trae direcciones: va al registro del envoltorio, no a la base ni a la interfaz.

**Escritorio.** La interfaz usa `PrintQueuePort` (`enqueue`, `list`, `retry`, `dismiss`) por el puente `mtPosPrintQueue`, con el mismo control de remitente que el hardware. Un fallo de la base llega como `storage`. Al cerrar, la caja espera hasta 3 s el envío en curso; si no termina, el trabajo queda por revisar.

**Pantalla** (`/impresion` en app-pos), aprobada el 28 dic 2026:

- **Aviso en toda la caja**, solo cuando algo necesita al cajero: hay trabajos fallidos, o una impresora lleva 3 intentos sin responder. Un tropiezo corto no avisa.
- **Por revisar.** Si pudo haber salido, pide mirar el papel: «Sí salió» lo quita e «Imprimir otra vez» lo repite. Si seguro no salió, muestra la causa: «Imprimir» o «Descartar», que pide confirmación. Quitar un trabajo no toca la venta.
- **En espera.** Solo informa: salen solos.
- **Sin PIN:** lo resuelve el cajero en plena fila.
- **Impresora quitada:** el trabajo no se manda a otra, porque los bytes se generaron para el papel y el QR de la original. Solo se puede quitar.
- Consulta la cola local cada 5 s y después de cada acción. No usa la red.

**Pruebas.** `print-queue.spec.ts` corre contra SQLite real, también con el adaptador asíncrono de Android (`POS_LOCAL_DB_ASYNC=1`). La prueba de humo de Electron encola con la impresora apagada, reinicia la cola sobre la base cifrada y verifica que el tiquete salga una sola vez.

**Pendiente:**

- conectar la impresión al cobro (con el número del tiquete en `label`) y la reimpresión desde la venta;
- cómo se marca una copia reimpresa (`dispositivos.md`, va con lo fiscal);
- las comandas por estación (fase 2).

## 5. Configuración de impresoras

Aprobado el 28 dic 2026.

1. **Manda la caja, no el servidor.** La dirección depende del equipo y de la red del local, y se debe poder cambiar sin internet. Vive en la tabla local `printer` (migración 15) y no viaja por sync: una caja reinstalada se configura de nuevo. La tabla `Printer` del servidor queda para las comandas por estación (fase 2).
2. **PIN y permiso `update Printer`.** Lo tienen el administrador y el supervisor; el cajero no, porque la dirección decide a qué equipo van los tiquetes. El PIN abre una sesión en el proceso principal (`PrinterAdmin`) que vence a los 5 minutos sin uso. Cada cambio se valida allí, no en la pantalla, y guarda quién lo hizo (`updated_by`).
3. **Solo la red del local.** Se aceptan IPv4 completas de redes privadas, enlace local o el mismo equipo. Una IP pública o un nombre de host se rechazan: un nombre podría resolver a internet. `listPrinters` sigue sin direcciones; solo se entregan con la sesión abierta.
4. **Una impresora de tiquetes como máximo.** La primera lo es sola, y desmarcarla no deja la caja sin una. Si se quita y queda una sola, esa pasa a serlo; si quedan varias, la pantalla pide elegir, para no mandar los tiquetes a la cocina.
5. **Sin reiniciar.** Los cambios aplican de inmediato (`DesktopHardware.setPrinters`). Los trabajos en cola usan la dirección nueva en el siguiente intento; los de una impresora quitada fallan y quedan a la vista (§4).
6. **`printers.json` se importa una sola vez**, si la tabla nunca ha tenido impresoras. Quitar una es un borrado lógico, y por eso no vuelve a importarse. Las entradas inválidas se omiten y se registran. Después, el archivo se ignora.

**Pantalla** (`/impresoras` en app-pos): listar e imprimir una prueba no piden PIN; agregar, editar, quitar y abrir el cajón de prueba, sí. El enlace en la esquina es provisional, hasta que exista el menú de la caja.

**Límites:**

- Los comercios que ya existen no reciben solos el permiso del supervisor (`permisos.md`, cambios en `SYSTEM_ROLES`). El administrador sí puede, porque tiene todos los permisos.
- Sin usuarios con PIN en la caja no se puede configurar: llegan con la primera descarga.
- El formulario solo agrega impresoras de red. USB y Bluetooth esperan los equipos.

## 6. Aperturas del cajón sin venta

Aprobado el 28 dic 2026.

1. **Quién puede.** Quien tenga `create CashMovement`, que ya tienen el cajero (como él mismo), el supervisor y el administrador. Cada apertura pide el PIN de quien abre. No necesita un supervisor: el control es el registro.
2. **Motivo obligatorio** (`DRAWER_REASONS` en `shared-contracts`): dar cambio, corregir un vuelto, contar el efectivo u otro, que exige escribirlo.
3. **Primero se registra y después se abre.** `recordDrawerOpening` guarda `drawer_opening` (migración local 17) y el evento `DrawerOpened` en la misma transacción (regla 4). Si no se puede registrar, el cajón no se abre. Si la impresora falla, queda el intento: es preferible a una apertura sin registro. El pulso se envía una sola vez.
4. **En el servidor** queda como `CashMovement` de tipo `DRAWER_OPEN_NO_SALE` y monto 0. `reason` lleva el código del motivo y, si hay nota, `CÓDIGO: nota`. Un motivo que el backend no conoce, de una caja más nueva, se guarda igual. No revisa permisos: la apertura ya ocurrió.
5. **Con o sin turno.** Queda en el turno abierto, si lo hay (docs/specs/turnos.md); abrir el cajón no lo exige. Por eso `CashMovement.shiftId` acepta vacío y la terminal va en `terminalId` (migración `20261228120000_drawer_openings`). Las entradas y salidas de efectivo sí lo exigen, y abren el cajón sin crear además una apertura (docs/specs/turnos.md §3).
6. **La interfaz no puede abrir el cajón imprimiendo.** El proceso principal revisa cada trabajo, directo o de la cola, contra la lista de comandos de `EscPosBuilder` sin el pulso (`assertPrintable`), y rechaza cualquier otro byte de control. El cobro tendrá su propio canal.
7. **El cajón de prueba de «Impresoras»** también se registra, con el motivo `PRINTER_TEST`. Lo cubre la sesión con PIN y `update Printer` (§5).

**Orden de despliegue: la oleada de tenants y luego el backend; las cajas, en cualquier momento.** Con el tenant sin migrar, el backend nuevo falla al guardar la apertura; queda `FAILED` y se reintenta. La caja retiene `DrawerOpened` hasta que el servidor anuncie la capacidad `drawerOpened`, así que un backend anterior o revertido no lo rechaza (docs/specs/protocolo-sync.md, «Capacidades del servidor», con el límite de las réplicas mezcladas).

**Límites por resolver antes del reporte de aperturas:**

- **Sucursal.** El evento y `CashMovement` guardan la terminal, no la sucursal. Si la terminal se traslada, sus aperturas anteriores aparecerían en la sucursal nueva. No afecta al piloto, que tiene una sola.
- **Hora.** Es la del equipo. Con el reloj alterado, la apertura llega con esa hora y sin ninguna señal: abrir el cajón no exige el reloj verificado, como sí lo exige la venta.

**Pantalla** (`/cajon` en app-pos), con un enlace provisional junto al de «Impresoras».

**Fuera de esta entrega:** el reporte de aperturas en app-admin.
