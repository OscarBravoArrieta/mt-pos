# Prueba de concepto de hardware: resultados

Criterio (`docs/arquitectura.md` §8): **imprimir el tiquete con QR y abrir el cajón desde Electron (USB) y desde Android (red y Bluetooth) con los equipos de la lista corta.**

**Estado: fase 1 superada (7 de diciembre de 2026). Las fases 2 y 3 esperan los equipos.** La lista corta de hardware certificado (§3) todavía no está definida.

| Fase | Qué cubre                                                                 | Necesita                                        | Estado    |
| ---- | ------------------------------------------------------------------------- | ----------------------------------------------- | --------- |
| 1    | Bytes ESC/POS, `HardwarePort`, puente IPC de Electron e impresión por red | Nada: impresora virtual                         | Superada  |
| 2    | Impresora USB en Windows por el spooler                                   | Una impresora USB con su driver                 | Pendiente |
| 3    | Android: impresión por red y por Bluetooth clásico (SPP)                  | Un equipo Android y una impresora con Bluetooth | Pendiente |

## 1. Lo que se construyó

**`libs/pos/hardware`** (`platform:agnostic`, corre igual en Electron y en el WebView de Android):

- **Constructor ESC/POS:**
  - comandos de inicio, página de códigos, alineación, negrita y tamaño;
  - avance de papel, corte, pulso del cajón y QR nativo (`GS ( k`, modelo 2).
- **Texto a bytes en CP858 y Windows-1252**, con tildes, ñ, ¿, ¡ y €:
  - lo que la página no tiene se translitera;
  - los caracteres de control se eliminan.
- **Perfiles de impresora:** ancho (58 u 80 mm), columnas, tabla de códigos, QR, tipo de corte y pulso del cajón.
- **Plantilla del tiquete:** recibe todo ya formateado, así que los textos visibles salen del i18n de la app y los montos del motor de impuestos.
- **Puertos y puente:**
  - `HardwarePort` (lo que usa Angular) y `PrinterTransport` (lo que implementa cada envoltorio);
  - el contrato del puente IPC, con errores tipados (`offline`, `timeout`, `unsupported`, `invalid`).
- **Decodificador ESC/POS** en `src/testing`, para las pruebas y la impresora virtual.

**`apps/app-pos-desktop`:**

- **Transporte TCP 9100** en el proceso principal, con tiempo máximo.
- **`DesktopHardware`:**
  - guarda la configuración de las impresoras, con sus direcciones;
  - pone en cola un trabajo a la vez por impresora.
- **IPC con validación:**
  - solo responde a las ventanas de la caja;
  - valida el id de la impresora, que lleguen bytes y el tamaño máximo (1 MB).
- **Preload:** expone solo `listPrinters` y `print`.

## 2. Resultados

**Pruebas unitarias de la librería: 30 de 30.** Cubren:

- los bytes esperados de cada comando, según la referencia de Epson;
- las páginas de códigos;
- el QR con longitud de dos bytes;
- la maquetación en 58 y 80 mm;
- un nombre de producto con comandos inyectados;
- los mensajes de error que cruzan a la interfaz, sin host ni puerto.

**Prueba de humo dentro de Electron 45.4.1: 20 de 20** (33 de 33 desde el 30 dic 2026, con el QR ráster, la cola, la configuración de impresoras, el cajón y el tiquete del cobro; el pulso del cajón ya no va dentro del tiquete). Recorre el camino real: página, preload compilado, IPC, transporte TCP y una impresora virtual que decodifica lo recibido.

| Verificación                                | Resultado                                                |
| ------------------------------------------- | -------------------------------------------------------- |
| La página solo ve el puente, sin Node       | `listPrinters` y `print`; `require` no existe            |
| `listPrinters` no expone direcciones        | Solo id, nombre y perfil                                 |
| Tiquete de 80 mm completo                   | 1.035 bytes recibidos tal cual                           |
| Tildes, ñ y ¡ legibles                      | Bogotá, Muñoz, Café, ¡vuelva pronto!                     |
| QR fiscal intacto                           | El contenido llega idéntico                              |
| Corte y pulso de cajón                      | 1 y 1; sin bytes desconocidos                            |
| Tiquete de 58 mm                            | La línea más ancha mide 32 columnas                      |
| Apertura del cajón sin venta                | Solo el pulso, sin corte                                 |
| Tres tiquetes a la vez a la misma impresora | Llegan enteros y en orden                                |
| Impresora apagada                           | `offline` en 12 a 37 ms, con mensaje genérico            |
| Impresora que no responde                   | `timeout` al vencer el tiempo máximo (3 s en la prueba)  |
| Impresora USB                               | `unsupported` (fase 2)                                   |
| Peticiones inválidas                        | `invalid`: impresora desconocida, vacío, no bytes, >1 MB |
| Impresora que no cierra la conexión         | Se da por impreso tras el margen de 1,5 s                |
| Impresora que corta la conexión             | `uncertain`: pudo haber impreso, no se reintenta solo    |
| Ventana que no es de la caja                | Rechazada                                                |
| Ventana de la caja llevada a otra URL       | Rechazada                                                |
| Errores que llegan a la interfaz            | Sin host ni puerto                                       |

## 3. Hallazgos

1. **Con TCP 9100 la caja no sabe si el tiquete salió.**
   - Una impresora sin papel, con la tapa abierta o colgada acepta la conexión. El tiquete queda en el búfer del sistema y la caja lo da por impreso.
   - Para confirmarlo hay que pedirle el estado a la impresora con `DLE EOT` antes y después de imprimir. El protocolo de estado cambia según el fabricante, así que se implementa con los equipos de la lista corta.
   - Mientras tanto, la venta no depende de la impresión: si el tiquete no sale, se reimprime desde la venta guardada.
2. **Algunas impresoras de red no cierran la conexión al terminar.**
   - Si la caja esperara ese cierre, reportaría un error con el tiquete ya impreso.
   - Por eso, con los datos ya entregados al sistema operativo, el trabajo se da por impreso tras 1,5 s de margen.
3. **El texto del catálogo puede llevar caracteres de control.** Un nombre de producto con un byte `ESC` o `GS` podría abrir el cajón o cortar el papel. La librería los elimina siempre, y hay una prueba para ese caso.
4. **La tabla de códigos depende del fabricante.**
   - En Epson, `ESC t 19` es PC858; otras marcas usan otros números.
   - Va en el perfil de cada impresora y se fija al certificar cada equipo.
5. **Un error después de enviar no dice si el tiquete salió.** Si la conexión se corta o vence el tiempo con los datos ya enviados, el error es `uncertain`. No se reintenta solo, porque duplicaría el tiquete; el cajero decide si reimprime.

## 4. Revisión de reglas offline (guardian-offline)

Corregido en esta fase:

- Un `printers.json` dañado impedía abrir la caja. Ahora la caja abre sin impresoras y el error queda en el registro.
- El IPC confiaba solo en el id de la ventana. Ahora exige la ventana de la caja, su marco principal y una URL del shell. Además, la ventana no puede navegar fuera del shell ni abrir ventanas nuevas, y se niegan todos los permisos del navegador.
- `POS_DEV_SERVER_URL` se aceptaba en el instalador. Ahora solo vale sin empaquetar y solo con `http://localhost`.
- Los mensajes de error que cruzan a la interfaz llevaban host y puerto. Ahora llevan un texto genérico por tipo; el detalle queda en el registro del proceso principal.
- Otros: tipo `uncertain`, `wrap` rechaza anchos menores que 1, y `columns` parte un valor más ancho que la línea.

Reglas para el flujo de venta (se aplican cuando se construya la venta):

- Se imprime después de confirmar la transacción SQLite de la venta, fuera de ella, y la venta no espera el resultado.
- Ningún estado de la venta depende de la impresión. Si el tiquete no sale, se reimprime desde el historial. Si la impresora no tiene QR nativo, el QR sale como imagen ráster (`docs/specs/hardware.md` §3).

## 5. Pendiente

- [ ] **Lista corta de hardware certificado:** 2 impresoras, 1 cajón, 1 lector y 1 báscula de etiqueta, con sus perfiles.
- [ ] **Fase 2: impresora USB en Windows.**
  - Propuesta: enviar los bytes RAW por el spooler de Windows usando el driver del fabricante, que es como suelen estar instaladas en las tiendas. Se haría con FFI a `winspool` y una librería con binarios precompilados.
  - Descartado: `libusb`, porque obliga a reemplazar el driver con Zadig.
  - La propuesta se confirma antes de implementarla.
- [ ] **Fase 3: Android.**
  - Red por TCP.
  - Bluetooth clásico (SPP): hay que revisar los plugins de Capacitor 8 o escribir uno en Kotlin dentro de `app-pos-mobile`.
- [x] **QR en imagen ráster** para impresoras sin QR nativo (26 dic 2026): `GS v 0` con la matriz de `qrcode-generator` 2.0.4. Diseño en `docs/specs/hardware.md` §3. Falta confirmarlo con los equipos de la lista corta.
- [ ] **Estado de la impresora** con `DLE EOT` (hallazgo 1).
- [x] **Cola de impresión persistente con reintentos** (28 dic 2026): `PrintQueue` sobre `print_job`, conectada en el escritorio. Diseño en `docs/specs/hardware.md` §4.
- [x] **Configuración de impresoras en la base local** (28 dic 2026), con su pantalla. Diseño en `docs/specs/hardware.md` §5.
- [x] **Pantalla de la cola de impresión** (28 dic 2026), con aviso en toda la caja. Diseño en `docs/specs/hardware.md` §4.
- [x] **Registro de cada apertura del cajón sin venta** (28 dic 2026), con usuario, motivo y PIN. Diseño en `docs/specs/hardware.md` §6.
- [x] **Tiquete del cobro y su reimpresión** (30 dic 2026), sin pantalla todavía. Diseño en `docs/specs/hardware.md` §7.
- [ ] **Política de seguridad de contenido (CSP)** para el shell de la caja en Electron, cuando se defina el empaquetado.
- [x] **Regla de lint** que impida importar `@mt-pos/pos-hardware/testing` fuera de pruebas y herramientas (26 dic 2026): `@typescript-eslint/no-restricted-imports` en `eslint.config.mjs`, para todos los `/testing` de las librerías. Ver `docs/configuracion-librerias.md` §4.
