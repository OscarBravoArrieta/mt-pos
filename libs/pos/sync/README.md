# pos-sync

Sincronización de la caja con la nube: outbox, worker de sync e identidad del dispositivo. Protocolo en `docs/arquitectura.md` §2; autenticación en §5. Para un evento nuevo, skill `nuevo-evento-sync`.

- `appendToOutbox`: escribe el evento en la misma transacción que el cambio local (regla 4).
- `SyncWorker`: envía el outbox en lotes y aplica la respuesta. Corre aparte de la venta (regla 1).
- `createGraphqlSyncTransport`: `syncPush` y `syncPull` con `Authorization: Bearer`, y `syncServerInfo`, que es pública. Guarda las capacidades del último `syncServerInfo` y solo pide `lastReceivedSeq` si el servidor lo anunció (docs/arquitectura.md §2, «Capacidades del servidor»).
- `pairDevice`: canjea el código de `pair-device` y guarda la credencial.
- `DeviceSession`: cambia el secreto por un token de 15 minutos y lo renueva. El token vive solo en memoria.
- `DeviceCredentialStore`: puerto del almacén cifrado de la credencial. Lo implementa cada envoltorio: Electron `safeStorage` en `apps/app-pos-desktop/src/sync`; el Keystore de Android está pendiente.

Errores de red (`SyncTransportError.kind`):

| `kind`    | Qué pasó                                           | Qué hace la caja                                                                           |
| --------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `network` | No llegó al servidor                               | Queda offline; reenvía después                                                             |
| `server`  | El servidor respondió con error                    | Reenvía después; no marca contingencia                                                     |
| `auth`    | El servidor rechazó el token, el secreto o el lote | Reenvía después. Con `code = 'DEVICE_AUTH_FAILED'`, borra la credencial: hay que emparejar |

En todos los casos los eventos quedan en el outbox.

## Pruebas

`npx nx test pos-sync` (Vitest).
