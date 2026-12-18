// Prueba dentro de Electron (fase 3 de la prueba offline): la base local
// cifrada con SQLCipher, la llave en safeStorage, la venta y el worker de sync
// corren en el proceso principal real de Electron.
//
// Uso (desde la raíz):
//   npx esbuild tools/offline-poc/electron-smoke.ts --bundle --platform=node \
//     --format=cjs --external:electron --external:better-sqlite3-multiple-ciphers \
//     --tsconfig=tsconfig.base.json --outfile=tmp/offline-poc/electron-smoke.cjs
//   npx electron tmp/offline-poc/electron-smoke.cjs
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, safeStorage } from 'electron';
import { NestedTransactionError } from '@mt-pos/pos-local-db';
import { completeSale } from '@mt-pos/pos-feature-sale';
import { SyncWorker, type SyncTransport } from '@mt-pos/pos-sync';
import { newId } from '@mt-pos/shared-domain';
import {
  DatabaseKeyMissingError,
  getOrCreateDatabaseKey,
} from '../../apps/app-pos-desktop/src/local-db/database-key';
import { openEncryptedLocalDatabase } from '../../apps/app-pos-desktop/src/local-db/open-local-database';
import { SafeStorageDeviceCredentialStore } from '../../apps/app-pos-desktop/src/sync/device-credential-store';

const TERMINAL = newId();
const VARIANT = newId();
const CASH = newId();

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

async function run(): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail = '') =>
    checks.push({ name, ok, detail });

  const dir = join(tmpdir(), 'mt-pos-electron-smoke', String(Date.now()));
  const dbPath = join(dir, 'caja.db');
  const keyFile = join(dir, 'db.key');
  const migrationsDir = join(process.cwd(), 'libs/pos/local-db/migrations');

  // 1. Llave: se crea una vez y se guarda cifrada por el sistema operativo.
  const keyOptions = { keyFile, databaseFile: dbPath, storage: safeStorage };
  const keyHex = await getOrCreateDatabaseKey(keyOptions);
  add(
    'Llave en safeStorage: la misma al volver a leerla',
    (await getOrCreateDatabaseKey(keyOptions)) === keyHex,
  );
  add(
    'El archivo de la llave no contiene la llave en claro',
    !readFileSync(keyFile).toString('latin1').includes(keyHex),
  );

  // 2. Base cifrada con migraciones, venta y worker.
  let local = openEncryptedLocalDatabase({
    path: dbPath,
    keyHex,
    migrationsDir,
  });
  const [version] = await local.db.transaction((tx) =>
    tx.query<{ v: string }>('SELECT sqlite_version() AS v', []),
  );
  add(
    'Base local abierta en Electron',
    true,
    `Electron ${process.versions['electron']}, Node ${process.versions.node}, SQLite ${version?.v}`,
  );

  await local.db.transaction(async (tx) => {
    await tx.execute(
      'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
      [TERMINAL, newId(), newId()],
    );
    await tx.execute(
      "INSERT INTO sync_state (id, terminal_id, online, clock_skew_ms, initial_pull_at) VALUES (1, ?, 1, 0, '2026-12-01T00:00:00.000Z')",
      [TERMINAL],
    );
    await tx.execute(
      'INSERT INTO catalog_variant (id, sku, name, price) VALUES (?, ?, ?, ?)',
      [VARIANT, 'AGUA', 'Agua 600 ml', '2000.00'],
    );
    await tx.execute(
      "INSERT INTO payment_method (id, code, name, type, allows_change) VALUES (?, 'CASH', 'Efectivo', 'CASH', 1)",
      [CASH],
    );
    await tx.execute(
      `INSERT INTO numbering_cursor (numbering_range_id, document_type, prefix, range_to, next_number, valid_from, valid_to)
       VALUES (?, 'POS_EQUIVALENT', 'E1', 1000, 1, '2026-01-01', '2027-12-31')`,
      [newId()],
    );
  });
  const ctx = { terminalId: TERMINAL, now: () => new Date() };
  const sales = await Promise.all(
    [1, 2, 3, 4, 5].map(() =>
      completeSale(local.db, ctx, {
        saleId: newId(),
        cashierId: newId(),
        lines: [{ variantId: VARIANT, quantity: '1' }],
        payment: { paymentMethodId: CASH },
      }),
    ),
  );
  add(
    'Cinco ventas en paralelo con consecutivos E11..E15',
    sales.map((s) => s.documentNumber).join(',') === 'E11,E12,E13,E14,E15',
    sales.map((s) => s.documentNumber).join(','),
  );

  const transport: SyncTransport = {
    serverInfo: async () => ({
      serverTime: new Date().toISOString(),
      serverProtocolMin: 1,
    }),
    push: async (req) => ({
      serverTime: new Date().toISOString(),
      serverProtocolMin: 1,
      results: req.events.map((e) => ({
        eventId: e.eventId,
        status: 'APPLIED' as const,
      })),
    }),
  };
  const pushed = await new SyncWorker(local.db, transport, {
    ...ctx,
    appVersion: 'electron-smoke',
  }).drain();
  add(
    'Worker de sync: los cinco eventos confirmados',
    pushed.applied === 5,
    JSON.stringify(pushed),
  );

  let nested = false;
  try {
    await local.db.transaction(async () => {
      await local.db.transaction(async () => undefined);
    });
  } catch (error) {
    nested = error instanceof NestedTransactionError;
  }
  add('AsyncLocalStorage detecta la transacción anidada en Electron', nested);
  local.close();

  // 3. Cifrado: el archivo no es un SQLite legible ni abre con otra llave.
  const header = readFileSync(dbPath).subarray(0, 15).toString('latin1');
  add(
    'El archivo de la base está cifrado (sin la cabecera «SQLite format 3»)',
    header !== 'SQLite format 3',
    JSON.stringify(header.slice(0, 8)),
  );
  let wrongKeyFails = false;
  try {
    openEncryptedLocalDatabase({
      path: dbPath,
      keyHex: 'f'.repeat(64),
      migrationsDir,
    }).close();
  } catch {
    wrongKeyFails = true;
  }
  add('Con otra llave la base no abre', wrongKeyFails);

  // 4. Con la llave correcta, los datos siguen ahí.
  local = openEncryptedLocalDatabase({ path: dbPath, keyHex, migrationsDir });
  const [count] = await local.db.transaction((tx) =>
    tx.query<{ n: number }>('SELECT COUNT(*) AS n FROM sale', []),
  );
  add(
    'Reabierta con su llave: las cinco ventas siguen',
    count?.n === 5,
    `ventas ${count?.n}`,
  );
  local.close();

  // 5. Llave perdida con la base presente: error explícito, nunca otra llave.
  rmSync(keyFile);
  let missing = '';
  try {
    await getOrCreateDatabaseKey(keyOptions);
  } catch (error) {
    missing =
      error instanceof DatabaseKeyMissingError
        ? 'DatabaseKeyMissingError'
        : String(error);
  }
  add(
    'Sin llave y con la base presente: falla sin generar otra llave',
    missing === 'DatabaseKeyMissingError' && !existsSync(keyFile),
    missing,
  );

  // 6. Credencial de la caja (deviceId y secreto) en safeStorage.
  const credentialFile = join(dir, 'device.cred');
  const credentials = new SafeStorageDeviceCredentialStore(
    credentialFile,
    safeStorage,
  );
  const credential = {
    deviceId: TERMINAL,
    tenantId: newId(),
    deviceSecret: randomBytes(32).toString('base64url'),
  };
  await credentials.save(credential);
  add(
    'Credencial de la caja en safeStorage: la misma al volver a leerla',
    JSON.stringify(await credentials.load()) === JSON.stringify(credential),
  );
  add(
    'El archivo de la credencial no contiene el secreto en claro',
    !readFileSync(credentialFile)
      .toString('latin1')
      .includes(credential.deviceSecret),
  );
  await credentials.reject(credential.deviceSecret);
  add(
    'Al rechazarla, la caja queda sin emparejar y la credencial queda aparte como respaldo, cifrada',
    (await credentials.load()) === null &&
      !existsSync(credentialFile) &&
      JSON.stringify(await credentials.loadRejected()) ===
        JSON.stringify(credential) &&
      !readFileSync(`${credentialFile}.rejected`)
        .toString('latin1')
        .includes(credential.deviceSecret),
  );
  const restored = await credentials.restoreRejected(credential.deviceSecret);
  add(
    'Al restaurar el respaldo vuelve a ser la credencial activa',
    restored &&
      JSON.stringify(await credentials.load()) === JSON.stringify(credential) &&
      (await credentials.loadRejected()) === null,
  );

  add('Base de prueba en disco', existsSync(dbPath), dbPath);
  return checks;
}

void app.whenReady().then(async () => {
  let code = 1;
  try {
    const checks = await run();
    for (const c of checks)
      console.log(
        `  ${c.ok ? 'OK   ' : 'FALLA'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`,
      );
    code = checks.every((c) => c.ok) ? 0 : 1;
    console.log(
      code === 0
        ? '\nPRUEBA EN ELECTRON SUPERADA'
        : '\nPRUEBA EN ELECTRON FALLIDA',
    );
  } catch (error) {
    console.error(error);
  }
  app.exit(code);
});
