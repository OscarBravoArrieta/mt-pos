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

Perfiles genéricos (compatibles con Epson): `generic-80mm`, `generic-58mm`, y sus variantes con el QR en imagen `generic-80mm-raster-qr` y `generic-58mm-raster-qr`. En el escritorio se eligen por id en `printers.json` mientras no exista la pantalla de configuración.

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
4. **A los 10 minutos se deja de intentar.** Al prender la impresora no salen de golpe los tiquetes de toda la mañana. El plazo cuenta desde que se encoló, también con la caja cerrada. El cajero puede reimprimir (`retry`), y el plazo empieza de nuevo.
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

**Datos.** La migración local 14 solo agrega columnas. Los bytes se guardan en hexadecimal, porque el puerto `LocalDatabase` no pasa BLOB. El detalle de los errores trae direcciones: va al registro del envoltorio, no a la base ni a la interfaz.

**Escritorio.** La interfaz usa `PrintQueuePort` (`enqueue`, `list`, `retry`, `dismiss`) por el puente `mtPosPrintQueue`, con el mismo control de remitente que el hardware. Un fallo de la base llega como `storage`. Al cerrar, la caja espera hasta 3 s el envío en curso; si no termina, el trabajo queda por revisar.

**Pruebas.** `print-queue.spec.ts` corre contra SQLite real, también con el adaptador asíncrono de Android (`POS_LOCAL_DB_ASYNC=1`). La prueba de humo de Electron encola con la impresora apagada, reinicia la cola sobre la base cifrada y verifica que el tiquete salga una sola vez.

**Pendiente:**

- la pantalla de la cola y la configuración de impresoras en la base local;
- conectar la impresión al cobro y la reimpresión desde la venta;
- las comandas por estación (fase 2).
