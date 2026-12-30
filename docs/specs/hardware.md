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
- **Un error del QR no puede dejar la venta sin tiquete ni cajón.** `renderReceipt` lanza `EscPosError` si el QR no se puede imprimir, y con eso el tiquete no sale. El render y el encolado van después del commit de la venta y sus fallos no la tocan (§7). El cajón se abre aparte con `drawerPulseBytes` (§4), así que un fallo del render no lo afecta; el tiquete se reimprime desde la venta guardada. Desde el 30 dic 2026 lo llama `printSaleReceipt`, que responde `FAILED` en vez de lanzar. Hallazgo de `guardian-offline` del 26 dic 2026.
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

- llamar a la impresión del cobro desde la pantalla de venta (§7);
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

## 7. Tiquete del cobro y reimpresión

Aprobado el 30 dic 2026. **La entrega 1 (caja) está implementada; la 2 (datos del comercio por sync) está pendiente.** Código en `libs/pos/feature-sale/src/lib`: `print-sale-receipt.ts` (imprimir y reimprimir), `sale-receipt.ts` (contenido) y `receipt-texts.ts` (textos del papel). La cola está en `PrintQueue.enqueueReceipt`.

Todavía nadie lo llama en la caja: falta la pantalla de venta y su puente. Lo usan las pruebas y la prueba de humo de Electron.

### Diseño

1. **La venta guarda una copia de lo que imprime.** `completeSale` la escribe en su misma transacción, y es inmutable (regla 2). Una copia impresa en marzo debe decir lo mismo que el original de enero, aunque el comercio haya cambiado de dirección. Un dato que falte se guarda vacío y nunca impide vender.
2. **Se imprime después del commit, desde lo guardado.** `printSaleReceipt` lee la venta, nunca el carrito, arma el `ReceiptDocument` y lo encola con el número en `label`. `reprintSaleReceipt` hace lo mismo cuando alguien pide otro. Ninguna lanza: devuelven `QUEUED`, `ALREADY_QUEUED`, `ALREADY_PRINTED`, `NO_PRINTER`, `UNKNOWN_SALE`, `NOT_ALLOWED` o `FAILED`, y la venta sigue confirmada (regla 1).
3. **Corre donde está la base** (en el escritorio, el proceso principal). Así el tiquete sale aunque la ventana se recargue justo después de cobrar. El código es agnóstico y vive en `libs/pos/feature-sale`.
4. **Los textos impresos van en un catálogo aparte**, en español de Colombia, que recibe la función. No usan `$localize`, que solo existe en Angular. Es una excepción a la convención de i18n, limitada al papel.
5. **La cola sabe de qué venta es cada trabajo** (`print_job.sale_id`). Si el tiquete de esa venta sigue en la cola, en espera o por revisar, no se crea otro: responde `ALREADY_QUEUED` y la pantalla lleva a `/impresion`.
   - La interfaz no puede atribuirle un trabajo a una venta: `enqueueReceipt` no está en `PrintQueuePort`, y `enqueue` ignora ese dato.
   - La consulta, la decisión de original o copia y el encolado van en una sola transacción: dos toques seguidos no producen dos tiquetes.
   - Si el trabajo falló y su impresora ya se quitó, se reemplaza por uno nuevo para la impresora de tiquetes actual. Si no, esa venta no se podría reimprimir.
6. **Registro de lo impreso** (`receipt_print`, solo inserciones): venta, fecha, quién lo pidió, si fue original o copia, y si salió (`PRINTED`) o pudo haber salido (`UNCERTAIN`). La fila se escribe en la misma transacción que deja el trabajo en ese estado. `print_job` no sirve para esto, porque se limpia y el cajero puede quitar trabajos.
7. **El cajón va primero y no se espera.** En una venta en efectivo nueva, el pulso se envía una sola vez después del commit, y enseguida se encola el tiquete. Los dos usan la misma impresora y salen en ese orden. La venta es el registro de esa apertura: no crea además un `DrawerOpened`. Una venta `replayed` no abre el cajón; si hace falta, se abre desde `/cajon`, con registro (§6). **Pendiente:** se implementa con el puente de venta.

### Original o copia

La marca depende de lo registrado para la venta, no del botón que se usó. **Si pudo haber salido, cuenta como salido:** es preferible una «COPIA» de más que dos originales.

| Caso                                                               | Qué sale                                                    |
| ------------------------------------------------------------------ | ----------------------------------------------------------- |
| Primera impresión                                                  | original                                                    |
| La caja se apagó entre la venta y la impresión, y luego se imprime | original: nunca había salido                                |
| El trabajo seguro no salió, se descartó y se pide de nuevo         | original: nunca había salido                                |
| Reimpresión de una venta con tiquete registrado, aunque sea dudoso | «COPIA» arriba y abajo, con la fecha y hora de la copia     |
| «Imprimir otra vez» un trabajo en `/impresion`                     | los mismos bytes, sin cambiar la marca                      |
| `completeSale` responde `replayed: true`                           | el original si no se ha registrado ninguno; si no, nada     |
| Al arrancar, `resolvePendingSale` responde `CONFIRMED`             | igual que `replayed`: ese camino no pasa por `completeSale` |

- La copia conserva el número, la fecha y los valores de la venta. No consume consecutivo ni crea documento fiscal.
- **Límite:** con TCP, una impresora sin papel cuenta como impresa (`docs/pruebas-de-concepto/hardware.md` §3). El tiquete que se pida después sale como «COPIA», aunque el cliente no haya recibido el primero.
- **Límite:** el registro vive solo en la caja. Si se restaura un respaldo anterior a la impresión, puede salir otro original.
- **Límite, por decidir:** una caja que aún no ha recibido usuarios vende, pero no puede reimprimir, porque no hay a quién comprobarle el permiso.

**Quién reimprime.** Quien tenga `read` sobre esa venta: el cajero, las suyas; el supervisor y el administrador, todas. No hay permisos nuevos ni otro PIN. Se comprueba en la función, con el usuario que ya entró con su PIN: el puente de venta no acepta de la ventana un usuario sin verificar.

### Contenido mientras no haya proveedor fiscal

Muestra de 58 mm (32 columnas), generada con la plantilla actual. En 80 mm cambia solo el ancho. El encabezado, el título y el pie salen centrados; el total, en doble alto.

```text
MINIMERCADO LA ESQUINA
NIT 900.123.456-7
Sucursal Centro
Calle 10 # 5-20, Pasto
TIQUETE DE PRUEBA - Sin validez
ante la DIAN
Número: CJ127
Fecha: 30/12/2026 10:24 a. m.
Cajero: Ana Pérez
--------------------------------
Arroz Diana 500 g
  2 x 2.600                5.200
Jabón de loza
  1 x 5.950                5.950
Café molido a granel
  0,75 x 20.000 + imp.    15.750
--------------------------------
Subtotal sin impuestos    25.200
IVA 19 %                     950
IVA 5 %                      750
TOTAL                   $ 26.900
--------------------------------
Efectivo                  26.900
Recibido                  30.000
Cambio                     3.100
--------------------------------
TIQUETE DE PRUEBA
Sin validez ante la DIAN
```

- **Título:** «TIQUETE DE PRUEBA» y «Sin validez ante la DIAN», arriba y abajo. No imprime CUDE, ni siquiera el provisional, ni QR.
- **Impuestos:** un renglón por impuesto y tarifa. El subtotal sin impuestos y esos renglones suman el total.
- **Precio sin impuestos incluidos:** el precio unitario lleva «+ imp.», porque el total de la línea sí los incluye.
- **Centavos:** se muestran solo si algún valor del mismo bloque los tiene, y entonces en todo el bloque. No se redondea nada para imprimir.
- **Recibido y cambio:** solo si el medio admitía cambio al vender.
- **Hora:** siempre la de Colombia, sin depender de la zona horaria del equipo.
- **Dato que falta:** nunca se completa con el dato de hoy. Se omite el renglón, salvo los que hacen falta para que el tiquete sume: un impuesto sin nombre sale con su código y tarifa, y un pago sin nombre, como «Pago». Pasa en las ventas anteriores a la migración 20, que tampoco llevan «+ imp.».
- **Nombre del impuesto:** el de su tarifa, que es texto libre. Si dos tarifas de la venta tienen el mismo nombre, el renglón agrega la tarifa o el valor por unidad.
- **Sin marca de contingencia,** aunque la venta la guarde. `arquitectura.md` §4 la pide, pero depende de la respuesta del asesor.
- **Cambio al modo fiscal (pendiente):** lo decidirá el documento de la venta, no una opción de la caja. Hoy la venta local no guarda un CUDE, así que toda venta es de prueba. Con un CUDE real se imprimen el título legal, la resolución, el CUDE y el QR. Una venta de prueba sigue siendo de prueba para siempre.

### Datos y migraciones (solo de ampliación, regla 12)

| Entrega | Dónde    | Cambio                                                                                                                                                                                                                                                                                                                                    |
| ------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1       | Caja     | migración local 20: tablas `sale_receipt` (comercio, sucursal y cajero de cada venta) y `receipt_print`, con disparadores de inmutabilidad; columnas `price_includes_tax` en `sale_line`, `tax_name` en `sale_line_tax`, `method_name` y `method_allows_change` en `sale_payment`, y `sale_id`, `requested_by` e `is_copy` en `print_job` |
| 2       | Servidor | disparadores de `ChangeLog` para `TenantSettings` y `Branch`, con relleno de lo que ya existe                                                                                                                                                                                                                                             |
| 2       | Sync     | dos entidades nuevas en `syncPull`: comercio (global) y sucursal (solo la propia). Una caja anterior las ignora                                                                                                                                                                                                                           |
| 2       | Caja     | migración local 21: tabla `receipt_header`, y volver a pedir el pull desde 0 **sin borrar `initial_pull_at`**. Son datos del papel: su falta no puede impedir vender sin red (regla 1)                                                                                                                                                    |

Una caja con la migración 20 no puede volver a una versión anterior de la app, igual que con las anteriores.

### Entregas

1. **Caja:** copia en la venta, impresión, reimpresión y registro. Sin los datos del comercio, el tiquete de prueba sale sin ellos.
2. **Datos del comercio por sync:** servidor, contrato y caja.

La primera no depende de la segunda. Antes de cerrar cada una pasan `guardian-offline` y `revisor-migraciones`; el contenido del tiquete, también `revisor-fiscal`.

### Fuera de alcance

- La pantalla de venta, su puente IPC y el historial para buscar una venta. Hasta que existan, el cajero no ve este cambio: lo usan las pruebas y la prueba de humo de Electron.
- Imprimir en Android, que aún no maneja impresoras. La venta sí guarda allí su copia de los datos.
- Llenar `TenantSettings`, desde el alta del comercio o desde app-admin.
- La unidad de medida (kg, g): la caja no la recibe. La cantidad sale sin unidad.
- Enviar las reimpresiones al servidor. Quedan solo en la caja, igual que `print_job`.
- El comprobante de cierre de turno y el de entradas y salidas de efectivo (`turnos.md` §6).
- La factura electrónica y las notas.

### Pruebas

- La venta queda intacta si falla el armado, la cola o la base al encolar.
- Cada fila de la tabla «Original o copia», incluido un cierre de la caja en cada paso, y un trabajo dudoso que se reintenta, vence y se descarta: lo siguiente es «COPIA».
- Dos solicitudes a la vez producen un solo trabajo.
- Una copia sale igual al original, salvo la marca, después de cambiar el comercio, el cajero, el medio de pago y la tarifa.
- Los renglones suman el total de la venta, con IVA, INC y bolsas, y con precio con y sin impuestos.
- Un cajero no reimprime la venta de otro.
- Todo contra SQLite real y con el adaptador asíncrono de Android. En Electron, una venta con la impresora apagada imprime una sola vez al prenderla.

### Decisiones aprobadas (30 dic 2026)

1. **Marca de la copia:** «COPIA» con fecha y hora, si ya salió o pudo haber salido un tiquete.
2. **Tiquete sin proveedor fiscal:** «TIQUETE DE PRUEBA», sin CUDE ni QR.
3. **Quién reimprime:** el cajero sus ventas, sin PIN adicional; el supervisor y el administrador, todas.
4. **Copia de los datos impresos** dentro de la transacción de la venta (migración local 20).
5. **Textos del papel** en un catálogo propio, fuera de `$localize`.

El contenido legal definitivo, incluida la marca de la copia, se confirma con el asesor tributario antes del piloto.
