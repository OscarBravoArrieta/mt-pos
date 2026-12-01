# Prueba de concepto offline

Arnés de la fase 3. Resultados en `docs/pruebas-de-concepto/offline.md`.

Requiere `.env` con `TENANT_DATABASE_URL` y `TENANT_DATABASE_URL_DIRECT` (ver `.env.example`), y la base de prueba migrada.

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

Termina con `PRUEBA SUPERADA` (código 0) o `PRUEBA FALLIDA` (código 1). Imprime la semilla: con `SEED=<semilla>` se repite la misma secuencia de fallas. Las bases locales cifradas de las cajas quedan en la carpeta temporal del sistema.

## Prueba dentro de Electron

```bash
npx esbuild tools/offline-poc/electron-smoke.ts --bundle --platform=node \
  --format=cjs --external:electron --external:better-sqlite3-multiple-ciphers \
  --tsconfig=tsconfig.base.json --outfile=tmp/offline-poc/electron-smoke.cjs
npx electron tmp/offline-poc/electron-smoke.cjs
```

No necesita red ni base de Neon.

## Verificar tipos

`tsx` no verifica tipos: `npx tsc -p tools/offline-poc/tsconfig.json`.
