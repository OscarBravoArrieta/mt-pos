# Prueba de concepto offline

Arnés de la fase 3. Resultados en `docs/pruebas-de-concepto/offline.md`.

Requiere en `.env` (ver `.env.example`):

- `TENANT_DATABASE_URL` y `TENANT_DATABASE_URL_DIRECT`, con la base de prueba migrada.
- `CONTROL_PLANE_DATABASE_URL`, con el plano de control migrado. Sirve un Postgres en Docker.
- `TENANT_SECRETS_KEYS` / `TENANT_SECRETS_ACTIVE_KEY` y `ACCESS_TOKEN_KEYS` / `ACCESS_TOKEN_ACTIVE_KEY`.

El backend toma el tenant del token de la caja. Por eso la simulación registra la base de prueba en el plano de control como el tenant `offline-poc` (`libs/backend/tenancy/src/testing/local-tenant.ts`) y empareja cada caja con un código de `pair-device`. Además de cuadrar ventas y stock, comprueba lo siguiente:

- Sin token no se sincroniza.
- Un token sin firma se rechaza.
- Una caja no envía lotes de otra.
- Un secreto errado no da token.
- Un código no sirve dos veces.

## Simulación de dos cajas

```bash
npx nx build app-backend
npx tsx --tsconfig tsconfig.base.json tools/offline-poc/simulation.ts
```

Variables opcionales:

| Variable          | Por defecto | Qué hace                                                           |
| ----------------- | ----------- | ------------------------------------------------------------------ |
| `SALES_PER_CAJA`  | 100         | Ventas por caja durante el corte de red                            |
| `OFFLINE_MINUTES` | 0           | Minutos sin red repartiendo las ventas; `60` para la hora completa |
| `DROP_RATE`       | 0.3         | Probabilidad de perder la respuesta al reconectar                  |
| `SEED`            | aleatoria   | Semilla de las fallas de red (se imprime al final)                 |
| `PORT`            | 3401        | Puerto del backend que levanta el arnés                            |

Al final también verifica que `StockBalance` bajó exactamente lo que sumaron los movimientos de la corrida, con las dos cajas vendiendo la misma variante (ver «Saldo de inventario» abajo).

Termina con `PRUEBA SUPERADA` (código 0) o `PRUEBA FALLIDA` (código 1). Imprime la semilla: con `SEED=<semilla>` se repite la misma secuencia de fallas. Las bases locales cifradas de las cajas quedan en la carpeta temporal del sistema.

## Prueba dentro de Electron

```bash
npx esbuild tools/offline-poc/electron-smoke.ts --bundle --platform=node \
  --format=cjs --external:electron --external:better-sqlite3-multiple-ciphers \
  --tsconfig=tsconfig.base.json --outfile=tmp/offline-poc/electron-smoke.cjs
npx electron tmp/offline-poc/electron-smoke.cjs
```

No necesita red ni base de Neon. Prueba también la credencial de la caja en `safeStorage`.

## Dos cajas Electron con el sync del escritorio

```bash
npx nx build app-backend
npx tsx --tsconfig tsconfig.base.json tools/offline-poc/desktop-sync.ts
```

Usa las mismas variables que la simulación. Empaqueta `desktop-sync-caja.ts` con esbuild y lanza dos procesos de Electron, cada uno con su carpeta de datos. Cada caja:

1. Arranca sin servidor configurado y avisa `not-configured`.
2. Sin emparejar, mide el reloj. Como no está enrolada, no puede vender.
3. Rechaza un código falso y se empareja con el de `pair-device`.
4. Se enrola sola por `syncPull`: terminal, catálogo, medio de pago, rango DIAN, tarifas de impuestos, códigos de barras y el cajero con el hash de su PIN y su rol. Entra con el PIN del cajero; cinco PIN errados lo bloquean y, cinco minutos después, vuelve a entrar.
5. Vende `SALES` veces (5 por defecto). También vende una gaseosa de $2.380 con IVA 19 % incluido y dos bolsas: impuesto 526 (IVA 380 + INC 146). La bolsa está asignada a la tarifa de 2025 ($70) y se cobra a la de 2026 ($73), la vigente de su serie. Después vende escaneando el EAN-13 del agua, su paca x6 y una etiqueta de báscula de tomate de 1.250 g, con el formato por defecto (cantidades 1, 6 y 1,25). Se reinicia y envía lo pendiente.
6. El orquestador cambia el precio en el servidor cuando las dos cajas están al día. Cada caja lo recibe por `syncPull`, vende de nuevo y envía.
7. El orquestador suspende el comercio con `set-tenant-status` cuando las dos cajas lo piden. Cada caja vende, avisa `suspended` y conserva la venta en el outbox. Al reactivarlo, la envía sin emparejarse de nuevo.
8. Solo la Caja A: el orquestador la revoca con `revoke-device`. La caja pide emparejarse, sigue vendiendo, conserva el outbox y aparta su credencial, cifrada, en `device.cred.rejected`. Luego el orquestador deshace la revocación directo en la base de prueba, como un backend mal configurado que se corrige: la caja vuelve sola con su credencial, sin código, y envía lo que vendió (prueba el respaldo cada 2 s en vez de cada 5 min). El orquestador la revoca otra vez. Un código nuevo se rechaza sin gastarse si llega sin la base local, y también desde una copia de la base tomada al enrolarse, que va atrás de lo que el servidor ya recibió (`STALE_LOCAL_DATA`). La caja, con su base al día, se empareja con ese código, envía lo pendiente y descarta el respaldo.
9. Solo la Caja B: se restaura sobre su carpeta la copia de su base tomada al enrolarse, con la credencial vigente. El sync detecta que el servidor ya recibió más (`stale-local-data`), la caja no vende y la marca sobrevive al reinicio.

Al final se verifica en el servidor que cada terminal tenga todas sus ventas, unas con el precio viejo y otras con el nuevo, y que el plano de control registró la revocación (quién y por qué) y los dos cambios de estado en `TenantStatusChange`. También se verifica que la venta con impuestos tenga el mismo `taxTotal` y cada `SaleLineTax` que calculó la caja, con la clase y el código DIAN del tributo, la versión aplicada de la tarifa, su cálculo y su unidad, sin incidencias de impuestos en `SyncConflict`, y que la venta escaneada llegue con las mismas cantidades. Y que `StockBalance` siguió a los movimientos (ver «Saldo de inventario»). La base de prueba necesita las migraciones `20261211150000_change_log_triggers`, `20261212150000_change_log_taxes`, `20261212160000_sale_line_tax_dian_code`, `20261214150000_scale_label_format` y `20261214150100_change_log_barcodes` `20261214170000_change_log_users`, `20261214210000_sync_conflict_terminal_index` y `20261219150000_sale_line_tax_rate_copy`. El plano de control necesita `20261214200000_device_revocation`. El backend usa el puerto `PORT` (3402 por defecto).

## Una caja Android en el emulador

```bash
npx nx build app-backend
npx nx run app-pos-mobile:apk
npx tsx --tsconfig tsconfig.base.json tools/offline-poc/android-sync.ts
```

Necesita el SDK de Android (ver `apps/app-pos-mobile/README.md`). Usa el emulador o teléfono conectado; si no hay ninguno, arranca el AVD `AVD` (`mtpos-api37` por defecto), que se crea una vez con:

```bash
avdmanager create avd --name mtpos-api37 --package "system-images;android-37.0;google_apis;x86_64" --device pixel_6
```

En un equipo de 8 GB, baje el AVD a `hw.ramSize=1536M` y `hw.cpu.ncore=2` en `~/.android/avd/mtpos-api37.avd/config.ini`; la prueba lo arranca sin ventana.

El APK de depuración habla con `localhost:3000`; la prueba lleva ese puerto a su backend (`PORT`, 3402 por defecto) con `adb reverse`, así que el backend de desarrollo puede seguir corriendo. Sin red es modo avión y sin `adb reverse`, que va por adb y no por la red del teléfono. La prueba maneja la caja por el depurador remoto del WebView (DevTools sobre `adb forward`), con los ganchos que solo trae el build `mobile-development` (`apps/app-pos/src/platform/e2e-hooks.ts`). La caja:

1. Se instala limpia (sin base, sin frase de paso, sin credencial) y arranca sin emparejar.
2. Se empareja con el código de `pair-device`, se enrola por `syncPull` y queda registrada como `android`. Su base no empieza con el encabezado de SQLite: está cifrada.
3. Una venta que falla después de tomar el consecutivo no deja número ni evento: el rollback del plugin real deshace los dos. Un COMMIT rechazado por el plugin real (llave foránea diferida, como un disco lleno al confirmar) tampoco deja nada, y la caja sigue operando sin reiniciar: reabre la conexión.
4. Sin red vende `SALES` veces (5 por defecto). Los eventos esperan en el outbox.
5. Se cierra a la fuerza y se abre sin red: conserva las ventas pendientes.
6. Vuelve la red y envía todo.

Al final se verifica que el outbox local quedó `APPLIED` con `local_seq` 1..N, que el servidor tiene las mismas ventas con el número, el prefijo y el total de la caja, que `local_seq` y los consecutivos son contiguos, y que `StockBalance` siguió a los movimientos.

## Saldo de inventario

La simulación y las e2e de escritorio y de Android comprueban que `StockBalance` es la suma de los movimientos. La base de prueba tiene movimientos de corridas de antes de materializar el saldo, así que no se exige brecha cero. Al empezar se toma la brecha por llave (`stockGaps` en `verify.ts`) y al final se exige la misma. Si cada venta movió el saldo exactamente lo que sumaron sus movimientos, la brecha no cambia. También se exige que las dos cajas hayan vendido al menos una misma variante, para que haya habido contención.

Para ver o corregir esa brecha:

```bash
npx nx run app-backend:reconcile-stock -- --tenant offline-poc          # solo lista
npx nx run app-backend:reconcile-stock -- --tenant offline-poc --fix    # reconstruye
```

## Verificar tipos

`tsx` no verifica tipos: `npx nx typecheck tools-offline-poc` (también lo corre el CI).
