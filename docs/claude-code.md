# POS Especializado — Uso de Claude Code: hooks, subagentes, skills y plugins

Nov 23, 2026 · @OscarTomás

Casi todo lo definido en la arquitectura puede convertirse en configuración de Claude Code. El criterio para repartirlo: lo que debe pasar siempre y sin excepción va en un **hook**; un procedimiento que se repite va en una **skill**; una revisión que conviene hacer con ojos frescos va en un **subagente**. Todo vive en la carpeta `.claude/` del repositorio, versionada con el código.

## Hooks: lo que nunca debe depender de que alguien se acuerde

Se ejecutan solos, en momentos fijos, y no dependen del criterio del modelo. Se configuran en `.claude/settings.json`.

| Hook                            | Cuándo se ejecuta                    | Qué hace                                                                         | Regla que protege |
| ------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------- | ----------------- |
| Validar Prisma                  | Después de editar un `*.prisma`      | `prisma format` y `prisma validate`; si falla, Claude lo ve y corrige            | Datos             |
| Formato y lint                  | Después de editar `*.ts`             | Formatea y aplica lint solo al archivo tocado                                    | Convenciones      |
| Bloquear migraciones peligrosas | Antes de escribir un `migration.sql` | Rechaza `DROP COLUMN` o `RENAME` sin el paso expand/contract                     | 12                |
| Bloquear comandos destructivos  | Antes de un comando de terminal      | Impide `prisma migrate reset` o `db push` contra cualquier base que no sea local | 7 y 12            |
| Proteger secretos               | Antes de escribir un archivo         | Bloquea `.env`, credenciales y cadenas de conexión                               | 13                |
| Revisión al terminar            | Cuando Claude termina una tarea      | Corre `nx affected -t lint,test` y no da el trabajo por terminado si algo falla  | Todas             |
| Contexto al iniciar             | Al abrir una sesión                  | Muestra la rama, la fase actual y las decisiones abiertas                        | —                 |

Los números de la última columna son las reglas de `CLAUDE.md`.

## Subagentes: revisores especializados

Trabajan con su propio contexto, así que no llenan la conversación principal. Son ideales para revisar contra reglas. Se definen en `.claude/agents/` y conviene darles herramientas de solo lectura: revisan e informan, no editan.

| Subagente                   | Qué revisa                                                                                                                                                                            | Reglas    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `revisor-fiscal`            | Cambios en `shared/fiscal-co` y `shared/tax`: cálculo del CUDE, tarifas con vigencia, que nada salga de `FiscalGateway`. Es el más valioso: un error aquí es un problema con la DIAN. | 9 y 10    |
| `guardian-offline`          | Que no haya llamadas de red en el camino de la venta, outbox en la misma transacción, hechos inmutables, stock como movimientos, consecutivos por terminal                            | 1 a 6     |
| `revisor-migraciones`       | Patrón expand/contract, compatibilidad con cajas de versión anterior, aplicación en oleadas                                                                                           | 12        |
| `revisor-tenancy-seguridad` | `PrismaClient` globales, providers `Scope.REQUEST`, secretos, permisos CASL faltantes                                                                                                 | 7, 8 y 13 |

## Skills: procedimientos que se repiten

Cada skill explica cómo hacer bien una tarea típica de este proyecto. Se guardan en `.claude/skills/<nombre>/SKILL.md`.

| Skill               | Qué enseña                                                                                                                        | Cuándo crearla                                          |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `nuevo-evento-sync` | Contrato en `shared/contracts`, escritura en el outbox, handler idempotente en el backend, registro en `ProcessedEvent` y pruebas | Al iniciar la prueba offline; se usará decenas de veces |
| `nueva-migracion`   | Checklist expand/contract, SQL que Prisma no genera (como `NULLS NOT DISTINCT`) y cómo probarla contra varios tenants             | Con la primera migración                                |
| `nueva-lib-nx`      | Crear una librería con los tags correctos para que funcionen las reglas de dependencias                                           | Al crear el monorrepo                                   |
| `impuesto-colombia` | Modelar una tarifa nueva (porcentual o por unidad, como los impuestos saludables) y sus casos de prueba                           | Al construir `shared/tax`                               |
| `plantilla-escpos`  | Tiquete o comanda para 58 y 80 mm, con tildes y QR                                                                                | En la prueba de hardware                                |
| `adaptador-fiscal`  | Implementar `FiscalGateway` para el proveedor elegido                                                                             | Cuando se tenga la documentación del proveedor          |

## Plugin: empaquetar cuando haya equipo

Un plugin agrupa hooks, subagentes, skills y comandos en un solo paquete instalable. Con un desarrollador y un repositorio no hace falta: la carpeta `.claude/` versionada dentro del repo cumple la misma función. Vale la pena cuando se sumen desarrolladores al equipo o el proyecto se separe en varios repositorios; entonces todos instalan la misma configuración en un paso.

## Automatización fuera de la sesión

- **Revisión automática de PRs.** Claude Code puede correr en la integración continua (por ejemplo con GitHub Actions) y revisar cada pull request con los subagentes revisores.
- **Tareas programadas.** Por ejemplo, una revisión mensual de cambios normativos de la DIAN que afecten el tiquete POS, o de versiones nuevas de NestJS, Angular y Prisma.
- **Conectores MCP.** Neon ofrece un servidor MCP que permitiría a Claude Code crear y consultar proyectos de Neon directamente; sirve para la prueba de 200 proyectos. Verificar su estado actual antes de usarlo.

**Lo que no se automatiza:** la elección del proveedor fiscal y las respuestas del asesor tributario. Son decisiones del equipo. Lo que sí queda automatizado es que nadie las contradiga en el código.

## Por dónde empezar

No armarlo todo de una vez. Para la primera semana en Claude Code:

- [ ] Hook: validar Prisma.
- [ ] Hook: bloquear migraciones peligrosas.
- [ ] Hook: revisión al terminar.
- [ ] Subagente: `revisor-fiscal`.
- [ ] Subagente: `guardian-offline`.
- [ ] Skill: `nuevo-evento-sync`, en cuanto empiece la prueba offline.

El resto se agrega cuando una instrucción empiece a repetirse: esa es la señal de que debe convertirse en skill o en hook.
