/**
 * Concilia el saldo de inventario de un comercio (`docs/arquitectura.md` §2,
 * «Saldo de inventario»): compara cada `StockBalance` con la suma de sus
 * `InventoryMovement` y lista los saldos negativos.
 *
 *   npx nx run app-backend:reconcile-stock -- --tenant tienda-sol \
 *     [--variant <id>] [--fix]
 *
 * - `--tenant`: slug o id del tenant (ACTIVE o SUSPENDED).
 * - `--variant`: solo esa variante (id de `ProductVariant`).
 * - `--fix`: reconstruye desde los movimientos los saldos que no cuadran. Los
 *   movimientos no se tocan (regla 5): el saldo es solo su proyección.
 *
 * Solo imprime ids y cantidades; nunca la conexión.
 *
 * Variables: CONTROL_PLANE_DATABASE_URL, TENANT_SECRETS_KEYS y
 * TENANT_SECRETS_ACTIVE_KEY (ver .env.example).
 *
 * Salida: 0 si todo cuadra o se corrigió; 3 si hay diferencias sin `--fix`;
 * 1 si no se pudo (tenant, base); 2 si los argumentos son inválidos.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  describeError,
  TenantDatabaseError,
  withTenantDatabaseFromEnv,
} from '@mt-pos/backend-tenancy';
import { reconcileStock, type StockKey } from '@mt-pos/backend-feature-sync';

// En desarrollo, las variables salen del .env de la raíz (ignorado por git).
if (existsSync('.env')) process.loadEnvFile('.env');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const label = (k: StockKey) =>
  `bodega ${k.warehouseId} · variante ${k.variantId}${k.lotId ? ` · lote ${k.lotId}` : ''}`;

async function main(): Promise<number> {
  let values: { tenant?: string; variant?: string; fix?: boolean };
  try {
    ({ values } = parseArgs({
      options: {
        tenant: { type: 'string' },
        variant: { type: 'string' },
        fix: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  if (!values.tenant) {
    console.error('Falta: --tenant');
    return 2;
  }
  const fix = values.fix === true;
  if (values.variant !== undefined && !UUID.test(values.variant)) {
    console.error('--variant debe ser el id (UUID) de una variante');
    return 2;
  }

  return withTenantDatabaseFromEnv(
    process.env,
    values.tenant,
    async (db, slug) => {
      const report = await reconcileStock(db, {
        fix,
        variantId: values.variant,
      });
      for (const d of report.differences) {
        console.log(
          `${fix ? 'Corregido' : 'No cuadra'}: ${label(d)}: saldo ${d.actual ?? '(sin fila)'}, movimientos ${d.expected}`,
        );
      }
      for (const n of report.negatives) {
        console.log(`Negativo: ${label(n)}: ${n.quantity}`);
      }
      console.log(
        `${slug}: ${report.differences.length} saldos ${fix ? 'reconstruidos' : 'con diferencias'}, ${report.negatives.length} negativos.`,
      );
      return report.differences.length > 0 && !fix ? 3 : 0;
    },
  );
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof TenantDatabaseError) {
      console.error(`${error.code}: ${error.message}`);
      process.exitCode = 1;
      return;
    }
    // Plano de control, base u otro: sin URLs ni hosts.
    console.error(describeError(error));
    process.exitCode = 1;
  },
);
