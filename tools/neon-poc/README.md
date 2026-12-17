# Prueba de concepto Neon + Prisma

Arnés de la prueba de `docs/arquitectura.md` §8. Resultados en `docs/pruebas-de-concepto/neon.md`.

Requiere `NEON_API_KEY` en `.env` (llave de la organización, ver `.env.example`). Crea proyectos reales en Neon: **cuestan dinero en planes pagos**. Todos llevan el prefijo `mtpos-poc-`, y la limpieza solo toca ese prefijo.

El estado (ids de proyecto) y las mediciones quedan en `tools/neon-poc/.data/` (ignorada por git). Nunca se guardan URLs ni contraseñas: se piden a la API cuando hacen falta y viven solo en memoria (regla 13).

## Comandos

Todos con `npx tsx --tsconfig tsconfig.base.json tools/neon-poc/<archivo>`:

| Comando                    | Qué hace                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `cli.ts provision <N>`     | Crea proyectos hasta tener N; mide creación, cómputo listo y primera consulta                   |
| `cli.ts migrate`           | `prisma migrate deploy` del esquema real en oleadas (5 % canario, verificación, resto)          |
| `cli.ts migrate expand`    | Igual, con una migración expand sintética sobre una copia de las migraciones (no toca el repo)  |
| `cli.ts cold-start [n]`    | Espera a que n proyectos se suspendan y mide la primera consulta en frío y en tibio             |
| `cli.ts limit`             | Intenta crear un proyecto más y reporta qué responde Neon (si se crea, lo borra)                |
| `cli.ts status`            | Proyectos `mtpos-poc-*` en Neon y en el estado local                                            |
| `cli.ts cleanup [--yes]`   | Lista los proyectos `mtpos-poc-*`; con `--yes` los borra                                        |
| `memory.ts <pasos> <modo>` | Memoria con muchos clientes; pasos `50,200,500`; modo `per-client` o `routing`. Ver abajo       |
| `routing-check.ts`         | Aislamiento del prototipo que enruta por tenant (resultado esperado: **falla**, ver el informe) |

`memory.ts` necesita `--expose-gc` y, para 500 clientes, más heap:

```bash
npx tsx --expose-gc --max-old-space-size=4096 --tsconfig tsconfig.base.json tools/neon-poc/memory.ts 50,200,500 per-client
```

## Variables

| Variable              | Por defecto     | Qué hace                                                 |
| --------------------- | --------------- | -------------------------------------------------------- |
| `REGION`              | `aws-us-east-2` | Región de los proyectos nuevos                           |
| `CONCURRENCY`         | 5               | Proyectos creados o borrados en paralelo                 |
| `SUSPEND_SECONDS`     | (del plan)      | Suspensión del cómputo; solo en planes pagos (Scale: 60) |
| `MIGRATE_CONCURRENCY` | 10              | Tenants migrados en paralelo                             |
| `MAX_WAIT_MINUTES`    | 20              | Espera máxima de `cold-start` a que se suspendan         |

## Verificar tipos

`npx nx typecheck tools-neon-poc` (también lo corre el CI).
