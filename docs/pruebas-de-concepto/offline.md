# Prueba de concepto offline: resultados

Fecha: 1 de diciembre de 2026. Criterio (`docs/arquitectura.md` §8): **dos cajas Electron venden el mismo producto sin red durante una hora y, al reconectar, el stock y los consecutivos cuadran.**

**Resultado: superada, con salvedades.** El protocolo cumple el criterio: ninguna venta se pierde ni se duplica, los consecutivos cuadran y el stock es la suma exacta de movimientos, con fallas de red reales y un reinicio. Lo que **no** se probó tal cual dice el criterio está en la sección 5.

## 1. Qué se probó

| Pieza                                                      | Dónde                                                                      | Estado         |
| ---------------------------------------------------------- | -------------------------------------------------------------------------- | -------------- |
| Servidor: `syncPush` idempotente y handler `SaleCompleted` | `libs/backend/feature-sync`, Neon                                          | Fase 1 (PR #8) |
| Caja: base local, venta sin red, outbox y worker de sync   | `libs/pos/local-db`, `pos-feature-sale`, `pos-sync`                        | Fase 2 (PR #9) |
| Simulación de dos cajas contra el servidor real            | `tools/offline-poc/simulation.ts`                                          | Fase 3         |
| Base cifrada con SQLCipher dentro de Electron              | `apps/app-pos-desktop/src/local-db`, `tools/offline-poc/electron-smoke.ts` | Fase 3         |
| Dos cajas Electron con el sync del escritorio y el backend | `apps/app-pos-desktop/src/sync`, `tools/offline-poc/desktop-sync.ts`       | 11 dic 2026    |

## 2. Simulación de dos cajas

**Montaje:**

- Backend real (`dist/apps/app-backend`) contra la base de prueba en Neon.
- Dos terminales en el servidor, cada una con su rango DIAN.
- Dos cajas con la **base real del escritorio**: SQLite cifrado con SQLCipher mediante `openEncryptedLocalDatabase`, corriendo en Node.
- La venta y el worker reales, con lotes de 10 eventos.

**Guion:**

1. Se cae la red y las dos cajas venden el mismo producto, de 1 a 3 unidades por venta. El worker intenta enviar y falla.
2. Vuelve la red con fallas. Cada caja pasa obligatoriamente por estas tres, y después pierde respuestas al azar (30 %, con semilla reproducible):
   - **Respuesta perdida:** el servidor aplica el lote y la caja no se entera.
   - **Lote cortado:** el servidor alcanza a aplicar solo la mitad.
   - **Envío duplicado simultáneo:** el reintento llega mientras el primer envío sigue en el servidor.
3. **La caja A se reinicia** desde su archivo justo después de un lote cuya respuesta se perdió.
4. Se verifica contra Neon.

**Corridas:**

| Ventas por caja | Semilla  | Fallas (perdidas / cortados / duplicados) | Reinicios | Sincronización | Resultado |
| --------------- | -------- | ----------------------------------------- | --------- | -------------- | --------- |
| 20              | 20261201 | 3 / 2 / 2                                 | 1         | 52 s           | 17 de 17  |
| 100             | 1201     | 9 / 2 / 2                                 | 1         | 207 s          | 17 de 17  |

**Verificaciones**, por caja contra sus tablas locales, no contra la memoria del arnés:

- El outbox local queda todo en `APPLIED`.
- Las ventas del servidor son exactamente las de la caja: ni faltan ni sobran.
- **Cada venta del servidor coincide con el tiquete de la caja:** el número DIAN impreso, el rango, el total, las cantidades por línea y el pago.
- **Consecutivos del rango de la caja** (filtrados por rango, no por prefijo): de 1 a N, sin repetidos ni saltos, y el cursor local en N+1.
- **Movimientos de inventario:** son, uno a uno por id y cantidad, los que la caja envió, y su suma es igual a menos las unidades vendidas.
- `DeviceSyncState.lastPushedSeq` es igual a la última `localSeq`.
- Las tres fallas de red se ejercitaron en cada caja, y hubo un reinicio. Si no ocurren, la prueba falla.
- No hay conflictos ni rechazos, y hay un `ProcessedEvent` `APPLIED` por venta.

## 3. Prueba dentro de Electron

Electron 45.4.1 (Node 24.22.3), `better-sqlite3-multiple-ciphers` 13.2.0 (SQLite 3.54.1) en formato SQLCipher 4. Superada, 11 de 11:

- **Llave:**
  - se genera una vez y se guarda cifrada con la API asíncrona de `safeStorage` (DPAPI en Windows);
  - el archivo no contiene la llave en claro;
  - se escribe de forma atómica: temporal, `fsync` y `rename`.
- **Llave faltante:** si falta la llave y la base existe, falla con `DatabaseKeyMissingError` y **no** genera otra.
- **Base cifrada:**
  - el archivo no tiene la cabecera «SQLite format 3»;
  - con otra llave no abre;
  - con su llave, los datos siguen ahí.
- **Venta y worker:** cinco ventas en paralelo toman consecutivos seguidos y el worker confirma los cinco eventos, con un servidor simulado.
- **Transacción anidada:** `AsyncLocalStorage` la detecta en el proceso principal de Electron.

El paquete trae binarios precompilados con N-API: no hubo que compilar nada para Node ni para Electron.

## 4. Hallazgos

1. **Velocidad de sincronización:** unos 0,9 s por evento, porque cada evento hace unas diez consultas en serie a Neon. El backend corrió en Colombia y Neon está en `us-east-2`, así que casi todo son viajes de red.
   - En producción, el backend va en la misma región que Neon.
   - Si hace falta más, se puede procesar el lote con menos viajes de ida y vuelta.
   - Una caja que estuvo offline un día con 500 ventas tardaría unos 8 minutos con este montaje.
   - El transporte tiene un tiempo máximo por petición (30 s por defecto): el tamaño del lote debe caber holgado en él.
2. **Primera venta tras la caída de la red:** sale sin marca de contingencia (19 de 20 y 99 de 100 sí la llevaron), porque la caja se entera en el siguiente contacto con el servidor. El intervalo del latido (`checkClock`) define esa ventana. La regla fiscal de contingencia está pendiente del asesor tributario.
3. **Petición colgada:** una conexión medio abierta dejaba al worker esperando para siempre. Se corrigió con un tiempo máximo y aborto en el transporte, cubierto por una prueba unitaria. La simulación no lo ejercita de punta a punta.
4. **Datos de prueba:** cada corrida deja terminales y ventas en la base de prueba de Neon. Es desechable y no debe usarse para nada más.

## 5. Salvedades: lo que no se probó tal cual dice el criterio

- **«Durante una hora»:** la hora se comprimió, y las ventas se hacen lo más rápido posible. Con la hora real cambian el backoff, el latido y la marca de contingencia. Para correrla: `OFFLINE_MINUTES=60` (ver `tools/offline-poc/README.md`).
- **«Cajas Electron»:** la simulación con fallas de red usa la base cifrada real del escritorio pero corre en Node, no dentro de Electron. **Cerrada en parte el 11 dic 2026:** `tools/offline-poc/desktop-sync.ts` corre dos cajas, cada una en su proceso de Electron, contra el backend real. Usan el arranque del sync de `app-pos-desktop`: venden sin emparejar, se emparejan con `pair-device`, sincronizan solas y, tras reiniciar, envían lo pendiente. Las fallas de red inyectadas siguen probándose solo en Node.
- **`StockBalance` no se materializa:** el servidor solo registraba movimientos, así que no se probó la contención de dos cajas actualizando el mismo saldo. Se probó que el stock, como suma de movimientos, cuadra. **Cerrada el 15 dic 2026:** el servidor materializa el saldo en la misma transacción de cada movimiento (docs/specs/inventario.md, «Saldo de inventario»).
  - Una prueba de integración contra Neon envía a la vez ventas de dos cajas sobre las mismas dos variantes, con las líneas en orden contrario. Todas quedan `APPLIED`, sin interbloqueos, y el saldo baja exactamente lo que suman los movimientos. Un evento repetido descuenta una sola vez.
  - La simulación con fallas de red y la e2e de escritorio verifican al final que el saldo siguió a los movimientos de la corrida (`checkStockBalance` en `tools/offline-poc/verify.ts`).
- **Android:** el adaptador de `@capacitor-community/sqlite`, que es asíncrono, no se probó. **Cerrada el 16 dic 2026:** `tools/offline-poc/android-sync.ts` corre la caja en un emulador Android (API 37) contra el backend real, a través de `adb reverse`, y la controla por DevTools del WebView. Con la app instalada desde cero, la caja:
  - se empareja con `pair-device`, se enrola por `syncPull` y queda registrada como `android`; su base está cifrada con SQLCipher;
  - en una venta que falla después de tomar el consecutivo, deja el cursor y el outbox sin cambios;
  - vende 5 veces en modo avión, reinicia la app sin red sin perder lo pendiente y, al volver la red, envía todo;
  - termina con `local_seq` 1…5 `APPLIED`, consecutivos contiguos, las mismas 5 ventas en el servidor y el saldo de `StockBalance` siguiendo a los movimientos.

  Siguen abiertos:
  - el emulador necesita mucha memoria (ver `tools/offline-poc/README.md`);
  - las fallas de red inyectadas y la recarga del WebView a mitad de una transacción no se prueban en Android.

- **Otros:** el CUDE real y el registro de contingencias (`fiscal_incident`) quedan fuera. `syncPull` (terminal, catálogo, medios de pago y rangos) se probó el 11 dic 2026 con las dos cajas Electron: se enrolan por pull y reciben un cambio de precio. El 12 dic 2026 se agregaron las tarifas de impuestos: cada caja vende con IVA 19 % e INC de bolsas, y el servidor guarda el mismo impuesto. El 14 dic 2026 se agregaron los códigos de barras: cada caja vende escaneando un EAN-13, su paca x6 y una etiqueta de báscula de 1.250 g, y el servidor recibe las mismas cantidades (1, 6 y 1,25). Ese mismo día se agregaron los usuarios con PIN: cada caja recibe al cajero y su rol por pull, entra con su PIN sin red, queda bloqueada al quinto PIN errado y vuelve a entrar cinco minutos después; sus ventas ya pasan por el chequeo de `create Sale` (40/40). La interfaz y el IPC tienen pruebas unitarias.

## 6. Si una caja pierde la llave de su base

La caja no puede abrir su base. Pasa si se borra el archivo de la llave, si el perfil de Windows se reconstruye o si la app corre con otro usuario de Windows. Las ventas que no alcanzaron a sincronizar quedan inaccesibles, aunque ya tienen consecutivo DIAN impreso.

1. **No borrar ni sobrescribir la base.** La caja no genera otra llave: falla con `DatabaseKeyMissingError` o `DatabaseKeyUnreadableError`.
2. **Re-enrolar el equipo como una terminal nueva**, con otro `terminalId` y su propio rango DIAN (decisión del 30 nov 2026, `docs/specs/protocolo-sync.md`, «Caja que pierde su base local»). La terminal anterior se da de baja en appAdmin.
3. **Revisión fiscal:** con los consecutivos del rango anterior que el servidor no recibió (la diferencia entre el último confirmado en `DeviceSyncState` y el cursor), revisar con el asesor tributario cómo se reportan esos documentos.
4. **Decisión abierta:** guardar una copia de la llave en la nube, cifrada y como referencia a un secret manager (regla 13), para poder recuperar la base. Hay que proponerla y confirmarla antes de implementarla.
