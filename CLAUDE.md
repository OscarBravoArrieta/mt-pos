# CLAUDE.md — POS Especializado

POS SaaS para Colombia: minimercados, tiendas, droguerías y restaurantes. Debe vender, imprimir y facturar sin internet, y sincronizar al volver la red.
Arquitectura completa y el porqué de cada decisión: `docs/arquitectura.md`. Léelo antes de diseñar un módulo nuevo.
El detalle de cada módulo está en `docs/specs/`: `protocolo-sync.md`, `dispositivos.md`, `tenancy.md`, `permisos.md`, `inventario.md`, `motor-impuestos.md`, `hardware.md`, `turnos.md` y `fiscal.md`. Una decisión nueva va en la spec de su módulo; `docs/arquitectura.md` queda como visión general.

## Estado actual

- Fase: arranque del monorrepo y pruebas de concepto (sección 8 de `docs/arquitectura.md`).
- No construir módulos de negocio hasta cerrar las pruebas de concepto, salvo que se pida explícitamente.
- Piloto y MVP: minimercados, una sucursal, varias cajas. El modelo de datos ya incluye restaurantes (fase 2).

## Stack

- Monorrepo Nx, un solo `package.json` en la raíz, versiones exactas (sin `^`).
- Backend `apps/app-backend`: NestJS 12, GraphQL code-first con Apollo, Prisma, PostgreSQL en Neon, CASL (`@casl/ability`, `@casl/prisma`).
- Caja `apps/app-pos`: Angular 22 standalone; envoltorios `app-pos-desktop` (Electron) y `app-pos-mobile` (Capacitor, Android).
- `apps/app-admin` y `apps/app-public`: Angular 22 standalone + TailAdmin (Tailwind). `apps/app-movil`: Ionic + Angular + Capacitor.
- Antes de instalar o fijar una versión, verifica la última estable; no asumas versiones de memoria.

## Estructura (resumen)

- `libs/shared/*`: dominio puro, contratos, motor de impuestos (`tax`), fiscal Colombia (`fiscal-co`), permisos CASL (`authz`), UI. Se ejecuta en la caja y en el backend: debe dar el mismo resultado en ambos.
- `libs/shared/ui` (marca, tema claro/oscuro, íconos) y `libs/shared/tailadmin` (TailAdmin adaptado: layout de administración y componentes). Para aplicarlos a una app, usa la skill `aplicar-diseno-marca`.
- `libs/pos/*`: `sync`, `local-db` (SQLite), `hardware` (`HardwarePort`), `feature-*`.
- `libs/backend/*`: `tenancy`, `authz`, `feature-*`.
- Usa tags de Nx y `@nx/enforce-module-boundaries`: `app-public` y `app-movil` no importan `fiscal-co` ni `pos/*`.

## Reglas que no se rompen

1. **Offline-first.** Toda operación de la caja funciona sin red. Nunca agregues una llamada al servidor en el camino de una venta.
2. **Hechos inmutables.** Ventas, líneas, pagos, kardex, movimientos de caja y documentos fiscales no se editan ni se borran. Se corrigen con devolución, nota de ajuste o movimiento nuevo.
3. **Ids del dispositivo.** Lo que nace en la caja lleva UUIDv7 generado en la caja. El push de sync es idempotente por `eventId` y por `(terminalId, localSeq)`.
4. **Outbox en la misma transacción.** Todo cambio local escribe su evento en `outbox` dentro de la misma transacción SQLite.
5. **Stock = suma de movimientos.** Nunca escribas el saldo directo; registra `InventoryMovement`. `StockBalance` lo materializa el servidor.
6. **Consecutivos DIAN por terminal.** Cada terminal consume su propio rango (`numbering_cursor`); no coordines números entre cajas.
7. **Tenancy aislada.** Solo `libs/backend/tenancy` sabe cómo se resuelve la conexión a la base del cliente. Ningún módulo de negocio importa URLs, `PrismaClient` global ni ids de Neon.
8. **Tenant en contexto, no en scope de request.** El tenant viaja en `AsyncLocalStorage` (nestjs-cls). No uses providers `Scope.REQUEST`.
9. **Fiscal detrás de `FiscalGateway`.** Ningún código fuera del adaptador conoce al proveedor tecnológico. El CUDE se calcula en la caja; la firma y la transmisión las hace el proveedor.
10. **Impuestos como datos.** Tarifas con vigencia en `TaxRate`; nunca porcentajes en el código. Las líneas de venta guardan copia de la tarifa aplicada.
11. **Hardware detrás de `HardwarePort`.** Angular no habla con dispositivos. Los bytes ESC/POS se generan en `libs/pos/hardware`; el adaptador solo los envía.
12. **Migraciones expand/contract.** Nunca renombres ni borres una columna en un solo paso: hay cajas offline con versiones anteriores. Toda migración debe poder aplicarse a cientos de bases en oleadas.
13. **Secretos.** Cadenas de conexión y credenciales del proveedor fiscal van cifradas o como referencia a un secret manager. Nunca en el repo ni en logs.

## Datos

- Esquemas: `libs/backend/tenancy/prisma/tenant/schema.prisma` (base de cada cliente) y `.../control-plane/schema.prisma` (base central). Tablas propias de la caja: `libs/pos/local-db/migrations/local-sync.sql`.
- Dinero `Decimal(18,2)`, cantidades `Decimal(18,4)`, tarifas `Decimal(9,4)`. Nunca `Float` para dinero; en TypeScript usa una librería decimal, no `number`, para cálculos monetarios.
- Datos maestros llevan `deletedAt` (borrado lógico) para que la eliminación viaje por sync.
- Todo lo vendible es un `ProductVariant`. Un producto simple tiene una sola variante.
- `StockBalance` necesita `UNIQUE NULLS NOT DISTINCT` en SQL (Prisma no lo expresa).

## Convenciones

- Código, identificadores y nombres de archivos en inglés. Textos visibles al usuario en español de Colombia, siempre por i18n.
- Comentarios y documentación en español.
- TypeScript estricto. Sin `any` salvo en límites con librerías externas, con comentario.
- Pruebas: el motor de impuestos, el cálculo del CUDE, el protocolo de sync y la resolución de tenants necesitan pruebas unitarias con casos reales antes de usarse.

## Comandos

- Instalar: `npm ci`
- Probar lo afectado: `npx nx affected -t test`
- Lint: `npx nx affected -t lint`
- Tipos: `npx nx affected -t typecheck` (Vitest no verifica tipos; incluye `tools/*`)
- Validar esquemas: `npx prisma validate --schema libs/backend/tenancy/prisma/tenant/schema.prisma` (y `.../control-plane/schema.prisma`)
- Migrar el plano de control: `npx nx run app-backend:migrate-control-plane` · tenants en oleadas: `npx nx run app-backend:migrate-tenants` (orden en `docs/specs/tenancy.md`)
- Backend: `npx nx serve app-backend` (http://localhost:3000/api)
- Panel de administración: `npx nx serve app-admin` (http://localhost:4200; qué revisar en `docs/configuracionInicial.md`)
- Caja en navegador: `npx nx serve app-pos` · en Electron: `npx nx serve app-pos-desktop`
- Caja Android: `npx nx run app-pos-mobile:cap-sync` y luego `npx nx run app-pos-mobile:cap-open`
- Workspace con path aliases en `tsconfig.base.json` (sin workspaces de npm): Angular no admite project references.

## Al trabajar

- Si un cambio toca una de las reglas anteriores, detente y pregunta antes de seguir.
- Si una decisión no está en `docs/arquitectura.md` ni en `docs/specs/`, propónla y pide confirmación; no la inventes en silencio.
- Pendientes externos que pueden cambiar el diseño fiscal: numeración en contingencia y datos mínimos del comprador (asesor tributario); si el proveedor acepta el CUDE calculado en la caja.
- El plan de hooks, subagentes y skills está en docs/claude-code.md. Si una instrucción se repite, propón convertirla en skill o hook según ese documento.
