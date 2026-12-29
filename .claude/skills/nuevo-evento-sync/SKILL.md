---
name: nuevo-evento-sync
description: Agrega un evento de sincronización caja → nube (SaleCompleted, ShiftOpened, StockAdjusted, CashMovementRecorded...). Cubre el contrato del payload en shared-contracts, la escritura en el outbox dentro de la misma transacción SQLite, el handler idempotente del backend con ProcessedEvent y las pruebas. Úsala cada vez que la caja deba informar algo a la nube, o cuando pidan "nuevo evento de sync", "evento del outbox" o "syncPush".
---

# Nuevo evento de sincronización

Todo lo que pasa en la caja llega a la nube como un **evento inmutable** del outbox. Protocolo completo: `docs/specs/protocolo-sync.md`. Esta skill protege las reglas 1 a 6 de `CLAUDE.md`.

Ya existen y no se reescriben:

| Pieza                                                                                                  | Dónde                                              |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Sobre del evento (`SyncEventDraft`, `SyncEvent`, `JsonValue`, `SYNC_PROTOCOL_VERSION`)                 | `libs/shared/contracts/src/lib/sync-event.ts`      |
| `newId()` (UUIDv7), `isUuidV7()`                                                                       | `libs/shared/domain/src/lib/ids.ts`                |
| `appendToOutbox(tx, ctx, evento)`, `readOutboxEvent(fila)` y el puerto `LocalDatabase` con su contrato | `libs/pos/sync/src/lib/`                           |
| Tabla `outbox` y mapeo de estados                                                                      | `libs/pos/local-db/migrations/local-sync.sql`      |
| Bitácora del push (`ProcessedEvent`, único por `eventId` y por `(terminalId, localSeq)`)               | `libs/backend/tenancy/prisma/tenant/schema.prisma` |

## Antes de empezar

Responde estas tres preguntas. Si alguna no está clara, pregunta al usuario antes de escribir código:

1. **¿Qué pasó?** El nombre va en pasado y en inglés: `SaleCompleted`, no `CompleteSale` ni `SaleCreate`. Un evento es un hecho que ya ocurrió; no es una orden.
2. **¿A qué agregado pertenece?** Por ejemplo `Sale`, `CashShift` o `InventoryAdjustment`, y su id: un UUIDv7 nacido en la caja con `newId()`. `appendToOutbox` rechaza otro tipo de id.
3. **¿Qué necesita la nube para reproducirlo sin preguntarle nada a la caja?** Eso es el payload: los datos del hecho, con valores copiados (nombres, tarifas, precios, consecutivo DIAN), nunca referencias que puedan cambiar.

## Pasos

### 1. Contrato del payload (`libs/shared/contracts`)

Crea `src/lib/events/<agregado>-<evento>.ts` (por ejemplo `sale-completed.ts`) y expórtalo en `src/index.ts`:

```ts
import type { SyncEventDraft } from '../sync-event';

export const SALE_COMPLETED = 'SaleCompleted' as const;

export type SaleCompletedLine = {
  readonly variantId: string;
  readonly description: string; // copia del nombre al momento de la venta
  readonly quantity: string; // cantidad como string decimal
  readonly unitPrice: string;
};

/** Venta cerrada en la caja. Hecho inmutable: se corrige con devolución (regla 2). */
export type SaleCompletedPayload = {
  readonly saleId: string;
  readonly documentNumber: string; // prefijo + consecutivo DIAN tomado en la caja (regla 6)
  readonly total: string; // dinero como string decimal, nunca number
  readonly lines: readonly SaleCompletedLine[];
};

export type SaleCompletedEvent = SyncEventDraft<
  typeof SALE_COMPLETED,
  SaleCompletedPayload
>;
```

- **`type`, no `interface`.** Una `interface` no es asignable a `JsonValue` (no tiene firma de índice implícita) y el compilador la rechaza como payload. Declara el payload y sus partes con `type`.
- **Solo JSON.** Dinero, cantidades y tarifas van como `string` decimal (ver `libs/shared/tax`). Fechas en ISO 8601. Nada de `Date`, `bigint` ni funciones; `JsonValue` lo impide en compilación.
- **Copia, no referencia.** Si el reporte o la DIAN necesitan el nombre, el precio, la tarifa o el consecutivo _tal como estaban_, cópialos al payload.
- **Compatibilidad.** Un campo nuevo es opcional (`campo?: string`); nunca se renombra ni se quita un campo. Si el cambio no es compatible, sube `SYNC_PROTOCOL_VERSION`. El backend debe seguir aceptando **toda versión que pueda seguir viva en el outbox** de una caja offline (paso 3).
- **Capacidad.** Agrega el tipo nuevo a `SYNC_CAPABILITIES` y a `EVENT_CAPABILITIES` (`src/lib/sync-capabilities.ts`): la caja lo retiene hasta que el servidor lo anuncie. Sin eso, un backend anterior lo deja `REJECTED` para siempre (`docs/specs/protocolo-sync.md`, «Capacidades del servidor»).

### 2. Escritura en la caja: una sola transacción (reglas 4 y 6)

En el caso de uso de la caja (`libs/pos/feature-*`), todo va **con el mismo `tx`**: el consecutivo, el cambio, el evento y la impresión encolada.

```ts
await db.transaction(async (tx) => {
  // Regla 6: el consecutivo DIAN se toma aquí, de numbering_cursor, en esta misma
  // transacción. El rango se elige por tipo de documento y fecha LOCAL de la sede
  // (AAAA-MM-DD en hora de Colombia, no toISOString(), que es UTC), nunca por un
  // id fijo: si un rango se agota, sigue el siguiente vigente.
  const [doc] = await tx.query<{ number: number; prefix: string }>(
    `UPDATE numbering_cursor SET next_number = next_number + 1
      WHERE numbering_range_id = (
        SELECT numbering_range_id FROM numbering_cursor
         WHERE document_type = ? AND next_number <= range_to AND valid_to >= ?
         ORDER BY prefix LIMIT 1)
      RETURNING next_number - 1 AS number, prefix`,
    [documentType, localDate],
  );
  // Sin rango disponible: decisión fiscal abierta (ver «Decisiones aún abiertas»).
  // El mensaje al cajero va por i18n, no escrito aquí.
  if (!doc) throw new NumberingExhaustedError(documentType);

  await tx.execute('INSERT INTO sale (...) VALUES (...)', [...]);
  await tx.execute('INSERT INTO sale_line (...) VALUES (...)', [...]);
  await appendToOutbox(tx, ctx, {
    eventType: SALE_COMPLETED,
    aggregateType: 'Sale',
    aggregateId: saleId,
    payload: { ...payload, documentNumber: `${doc.prefix}${doc.number}` },
  });
  // La impresión se ENCOLA en print_job; el envío a la impresora va después del commit.
  await tx.execute('INSERT INTO print_job (...) VALUES (...)', [...]);
});
```

Dentro de `work`, haz `await` de **cada** operación: un `appendToOutbox` sin `await` que falle deja la venta sin su evento. Y no abras otra `db.transaction()` adentro: quedaría esperando detrás de sí misma.

Prohibido:

- escribir en el outbox después del commit, en un `setTimeout`, en otro servicio o con un `tx` guardado (el contrato de `LocalDatabase` lo hace fallar);
- leer `next_number` por fuera del `tx`: dos cobros seguidos sacarían el mismo consecutivo;
- llamar a la red o al hardware dentro de la transacción o en el camino de la venta (reglas 1 y 11). Si la impresora no tiene papel, la venta no se deshace: el trabajo queda en `print_job` y se reintenta;
- hacer `UPDATE` o `DELETE` sobre ventas, líneas, pagos, kardex, movimientos de caja o documentos fiscales (regla 2). Una corrección es un evento nuevo (`SaleReturned`, `CashAdjustmentRecorded`);
- escribir el saldo de stock: se registra un movimiento (`InventoryMovement`) y, en la misma transacción del handler, se llama `applyStockMovements` de `libs/backend/feature-sync` con esos movimientos. Ningún handler escribe `StockBalance` por su cuenta (regla 5; docs/specs/inventario.md, «Saldo de inventario»).

Si el caso de uso necesita la hora, recíbela de `ctx.now()`; no uses `new Date()` suelto.

### 3. Handler del backend (`libs/backend/feature-*`)

El worker de la caja arma cada evento con `readOutboxEvent(fila)`, que le une `localSeq`; nunca envía `JSON.parse(fila.payload)` suelto. El push puede llegar repetido (reintentos, red intermitente). El handler distingue **tres casos** con `ProcessedEvent`:

| Lo que encuentra en `ProcessedEvent`                       | Qué es                               | Qué hace                                                                                                                                                                                       |
| ---------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nada con ese `eventId` ni con ese `(terminalId, localSeq)` | Evento nuevo                         | Lo aplica y registra `APPLIED`, en la misma transacción de Prisma.                                                                                                                             |
| El mismo `eventId` con estado `APPLIED` o `REJECTED`       | Duplicado                            | Responde el estado guardado, sin volver a aplicar.                                                                                                                                             |
| El mismo `eventId` con estado `FAILED`                     | Reintento de un error técnico        | **Lo vuelve a aplicar.** `ProcessedEvent` es una bitácora técnica, no un hecho: se actualiza a `APPLIED` cuando sale bien.                                                                     |
| El mismo `(terminalId, localSeq)` con **otro** `eventId`   | **Conflicto**, no duplicado          | **No confirma.** Guarda el evento para revisión (de forma idempotente por `eventId`), alerta y responde `CONFLICT`. Pasa si la caja reinició `local_seq` (datos borrados, tabla reconstruida). |
| El mismo `eventId` con **otro** `localSeq`, misma terminal | Duplicado tras reconstruir el outbox | Responde el estado guardado y alerta: `lastPushedSeq` puede quedar desalineado.                                                                                                                |
| El mismo `eventId` desde **otra** terminal                 | **Conflicto**                        | No confirma: dispositivo clonado o error. Responde `CONFLICT` y alerta.                                                                                                                        |

**Pushes simultáneos del mismo evento** (el worker reintenta por timeout mientras la primera petición sigue en el servidor):

- La inserción en `ProcessedEvent` va **primero** y en la misma transacción que el efecto. Si choca con la llave única (P2002 de Prisma), es duplicado: se responde el estado ya guardado, nunca `FAILED`.
- Para reintentar un `FAILED`, primero se **reclama**: `updateMany({ where: { eventId, status: 'FAILED' }, data: { status: 'APPLIED' } })` dentro de la transacción del efecto, y solo si `count === 1` se aplica. Así dos reintentos a la vez no aplican dos veces.
- El `FAILED` se registra solo si no existe la fila (`createMany` con `skipDuplicates`), fuera de la transacción que falló; nunca sobrescribe un `APPLIED`.
- Prueba obligatoria: dos pushes en paralelo del mismo evento aplican una sola vez.

Errores al aplicar (implementado en `libs/backend/feature-sync/src/lib/sync-push.service.ts`; decisiones en `docs/specs/protocolo-sync.md`):

- **Referencia inexistente (P2003):** casi siempre es orden de llegada (el turno se abrió offline y su evento aún no se aplica). Se responde `FAILED` con `MISSING_DEPENDENCY` y se reintenta; a las 24 horas del primer intento pasa a revisión (`REJECTED`, `DEPENDENCY_TIMEOUT`).
- **Llave única de negocio repetida:** se decide en el handler, no rechazando el evento. Por ejemplo, un consecutivo DIAN repetido aplica la venta y el inventario, y deja solo el documento fiscal como incidencia en `SyncConflict`.
- **Dato inválido** (forma, decimal, fecha, uuid; `PrismaClientValidationError` o códigos de datos de Prisma): `REJECTED` con `INVALID_PAYLOAD`. Nunca dejar un error determinista rebotando en `FAILED`.
- **Payload:** el handler copia los campos uno por uno, nunca propaga el objeto: un campo opcional nuevo de una caja más reciente no debe romper la escritura.
- **Identidad antes que tipo:** primero se busca el evento en `ProcessedEvent`; un duplicado se responde con lo guardado aunque su tipo o versión ya no tengan soporte.
- Al cliente solo le llega un código `SyncErrorCode`, nunca nombres de tablas ni valores.

Nunca:

- tratar la misma `(terminalId, localSeq)` como «ya aplicado»: si el `eventId` es otro, es otra venta y se perdería sin aviso;
- responder OK a un evento que quedó en `FAILED`;
- rechazar una venta porque «no cuadra» (stock negativo, precio distinto). La venta ya ocurrió: regístrala y genera una alerta para revisión.

Además:

- guarda la hora de recepción del servidor junto a `occurredAt` del dispositivo;
- acepta toda `protocolVersion` que pueda seguir en un outbox, con un conversor a la actual. Si no hay conversor, registra el evento crudo como `REJECTED` para revisión; nunca lo dejes rebotando. El aviso de «actualiza la caja» aplica a la sesión, no a los eventos ya escritos;
- no importes `PrismaClient` global ni resuelvas el tenant por tu cuenta: usa lo que da `libs/backend/tenancy` (reglas 7 y 8).

En la caja, el worker (`SyncWorker` en `libs/pos/sync`) toma los eventos con `status IN ('PENDING','SENT')`, sin `needs_review` y cuyo `next_attempt_at` ya pasó, en orden de `local_seq`, y traduce la respuesta según el mapeo de `local-sync.sql` y la migración local 3:

- `APPLIED` y `REJECTED` se guardan tal cual.
- `FAILED` vuelve a `PENDING` con `attempts + 1`, `last_error` y una espera creciente (`next_attempt_at`), para no martillar al servidor.
- `CONFLICT` vuelve a `PENDING` con `last_error` y `needs_review = 1`: sale del lote hasta que alguien lo revise, **sin detener** el envío de los eventos siguientes, y se muestra una alerta en la caja. Un evento atascado no puede frenar las ventas de después, que tienen 48 horas para llegar a la DIAN.
- Una falla de red marca la caja sin conexión (`online = 0`); un error del servidor (HTTP o GraphQL) no, porque hay red. Además, el worker consulta `syncServerInfo` como latido para medir el reloj aunque no haya eventos.

### 4. Pruebas

Como mínimo:

- **Contrato:** prueba de tipos con `expectTypeOf`: el payload extiende `JsonValue` y el evento tiene el `eventType` literal.
- **Caja:** con SQLite real (`node:sqlite`) y el esquema de `local-sync.sql`, como en `libs/pos/sync/src/lib/outbox.spec.ts`:
  - el cambio, el consecutivo y el evento quedan juntos;
  - si algo falla antes del commit, no queda ninguno;
  - dos cobros en paralelo sacan consecutivos distintos.
- **Backend:**
  - el mismo `eventId` dos veces se aplica una sola vez;
  - un `eventId` en `FAILED` se reintenta y queda `APPLIED`;
  - el mismo `(terminalId, localSeq)` con otro `eventId` da conflicto, no OK;
  - un evento con una `protocolVersion` anterior se sigue aceptando.

Las pruebas pueden usar módulos de Node aunque la librería sea `platform:agnostic`: la regla de lint excluye los `*.spec.ts`. Vitest no verifica tipos: corre también `npx tsc -p <lib>/tsconfig.spec.json --noEmit`.

### 5. Antes de cerrar

- Corre `npx nx affected -t lint test`. El hook de Stop también lo hace.
- Pide una revisión al subagente `guardian-offline` con la lista de archivos que tocaste.
- Si el evento lleva impuestos o datos fiscales, pide también una revisión a `revisor-fiscal`.

## Decisiones del protocolo

Cerradas (ver `docs/specs/protocolo-sync.md`):

- **Lote de `syncPush`:** `SyncPushRequest` y `SyncPushResponse` en `libs/shared/contracts/src/lib/sync-push.ts`. El desfase de reloj compara `deviceSentAt` con `serverTime`, nunca `occurredAt`.
- **Caja que pierde su base:** se vuelve a enrolar con otro `terminalId`, nueva secuencia y nuevo rango DIAN. Nunca se siembra `local_seq`.

Abiertas. No las inventes; pregunta:

- **Rangos de numeración agotados o vencidos:** qué hace la caja si no queda ningún rango vigente para el tipo de documento (decisión fiscal; ver `docs/arquitectura.md` §8). Además, `numbering_cursor` no tiene `valid_from`, así que un rango que llega por adelantado se usaría antes de tiempo: agregar `valid_from` (expand) al construir la numeración.
- **Pull de rangos:** el `syncPull` de `NumberingRange` nunca baja `next_number` en `numbering_cursor` (usar `MAX(next_number, ?)`); si lo baja, la caja repite consecutivos (regla 6).
- **Formato del número del documento:** prefijo y consecutivo sin separador (`CJ11`), a confirmar con `revisor-fiscal` contra el anexo técnico. Debe salir de una sola función compartida.
