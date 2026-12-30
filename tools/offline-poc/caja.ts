// Una caja simulada: la base local real del escritorio (SQLite cifrado con
// SQLCipher, apps/app-pos-desktop/src/local-db), la venta real
// (pos-feature-sale) y el worker de sync real (pos-sync) con red simulada.
import {
  completeSale,
  openShift,
  shiftState,
  resolveScan,
  signIn,
  SignInError,
} from '@mt-pos/pos-feature-sale';
import { SYSTEM_ROLES } from '@mt-pos/shared-authz';
import { newId } from '@mt-pos/shared-domain';
import {
  DeviceSession,
  SyncWorker,
  createGraphqlSyncTransport,
  pairDevice,
  type DeviceCredential,
  type DeviceCredentialStore,
  type FetchLike,
} from '@mt-pos/pos-sync';
import {
  openEncryptedLocalDatabase,
  type DesktopLocalDatabase,
} from '../../apps/app-pos-desktop/src/local-db/open-local-database';
import { FlakyTransport } from './flaky-transport';

export interface CajaSetup {
  readonly name: string;
  readonly dbPath: string;
  /** Llave de la base (en la caja real la guarda safeStorage). */
  readonly keyHex: string;
  readonly migrationsDir: string;
  readonly graphqlUrl: string;
  readonly terminalId: string;
  readonly branchId: string;
  readonly warehouseId: string;
  readonly variant: { id: string; sku: string; name: string; price: string };
  readonly paymentMethod: {
    id: string;
    code: string;
    name: string;
    type: string;
  };
  readonly numbering: {
    rangeId: string;
    prefix: string;
    rangeTo: number;
    validFrom: string;
    validTo: string;
  };
  readonly cashierId: string;
  /** Productos con impuestos (seedTaxedProducts); solo los usa desktop-sync. */
  readonly taxed?: { gaseosaVariantId: string; bolsaVariantId: string };
  /** Códigos a escanear en una venta (seedBarcodes); solo los usa desktop-sync. */
  readonly scanned?: readonly string[];
  /** PIN del cajero (seedCashier); solo lo usa desktop-sync. */
  readonly cashierPin?: string;
}

/**
 * Credencial en memoria: la simulación corre en Node, sin safeStorage. La de
 * Electron se prueba en electron-smoke.ts.
 */
class MemoryCredentialStore implements DeviceCredentialStore {
  private value: DeviceCredential | null = null;
  private rejected: DeviceCredential | null = null;
  async load() {
    return this.value;
  }
  async save(credential: DeviceCredential) {
    this.value = credential;
    this.rejected = null;
  }
  async reject(expectedSecret: string) {
    if (this.value?.deviceSecret !== expectedSecret) return;
    this.rejected = this.value;
    this.value = null;
  }
  async loadRejected() {
    return this.rejected;
  }
  async restoreRejected(expectedSecret: string) {
    if (this.value || this.rejected?.deviceSecret !== expectedSecret) {
      return false;
    }
    this.value = this.rejected;
    this.rejected = null;
    return true;
  }
}

export class Caja {
  local: DesktopLocalDatabase;
  worker: SyncWorker;
  readonly transport: FlakyTransport;
  readonly credentials = new MemoryCredentialStore();
  restarts = 0;

  constructor(
    readonly setup: CajaSetup,
    random: () => number,
  ) {
    this.local = this.open();
    // syncPush lleva el token, que la sesión pide con el secreto de la caja.
    const session = new DeviceSession({
      endpoint: this.endpoint(),
      store: this.credentials,
      appVersion: 'offline-poc',
      now: () => new Date(),
    });
    this.transport = new FlakyTransport(
      createGraphqlSyncTransport({ ...this.endpoint(), auth: session }),
      random,
    );
    this.worker = this.newWorker();
  }

  private endpoint() {
    return {
      url: this.setup.graphqlUrl,
      fetch: fetch as unknown as FetchLike,
      timeoutMs: 120_000,
    };
  }

  private open(): DesktopLocalDatabase {
    return openEncryptedLocalDatabase({
      path: this.setup.dbPath,
      keyHex: this.setup.keyHex,
      migrationsDir: this.setup.migrationsDir,
    });
  }

  private newWorker(): SyncWorker {
    return new SyncWorker(
      this.local.db,
      this.transport,
      {
        terminalId: this.setup.terminalId,
        appVersion: 'offline-poc',
        now: () => new Date(),
      },
      // Lotes chicos para que haya varios; esperas cortas para que la simulación
      // no tarde (en la caja real son segundos o minutos).
      { batchSize: 10, retryBaseMs: 50, retryMaxMs: 500 },
    );
  }

  /** Se apaga y se vuelve a abrir desde el archivo (p. ej. corte de luz). */
  restart(): void {
    this.local.close();
    this.local = this.open();
    this.worker = this.newWorker();
    this.restarts++;
  }

  /** Emparejamiento con el código de `pair-device` (requiere red). */
  async pair(code: string): Promise<DeviceCredential> {
    return pairDevice({
      endpoint: this.endpoint(),
      store: this.credentials,
      code,
      platform: 'windows',
      appVersion: 'offline-poc',
      // Lee la terminal de terminal_config: ya enrolada, el servidor
      // rechaza un código de otra terminal.
      db: this.local.db,
    });
  }

  /**
   * Enrolamiento sin pull (simulación): configuración, catálogo, medio de
   * pago, rango DIAN y el cajero con el rol `cajero`.
   */
  async enroll(): Promise<void> {
    const s = this.setup;
    await this.local.db.transaction(async (tx) => {
      await tx.execute(
        'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
        [s.terminalId, s.branchId, s.warehouseId],
      );
      // Sin pull no hay descarga que esperar: queda como completa.
      await tx.execute(
        `INSERT INTO sync_state (id, terminal_id, initial_pull_at) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET initial_pull_at = excluded.initial_pull_at`,
        [s.terminalId, new Date().toISOString()],
      );
      await tx.execute(
        'INSERT INTO catalog_variant (id, sku, name, price) VALUES (?, ?, ?, ?)',
        [s.variant.id, s.variant.sku, s.variant.name, s.variant.price],
      );
      await tx.execute(
        'INSERT INTO payment_method (id, code, name, type, allows_change) VALUES (?, ?, ?, ?, 1)',
        [
          s.paymentMethod.id,
          s.paymentMethod.code,
          s.paymentMethod.name,
          s.paymentMethod.type,
        ],
      );
      await tx.execute(
        `INSERT INTO numbering_cursor
           (numbering_range_id, document_type, prefix, range_to, next_number, valid_from, valid_to)
         VALUES (?, 'POS_EQUIVALENT', ?, ?, 1, ?, ?)`,
        [
          s.numbering.rangeId,
          s.numbering.prefix,
          s.numbering.rangeTo,
          s.numbering.validFrom,
          s.numbering.validTo,
        ],
      );
      await tx.execute('INSERT INTO pos_user (id, name) VALUES (?, ?)', [
        s.cashierId,
        'Cajera de prueba',
      ]);
      await tx.execute(
        'INSERT INTO pos_role (id, name, rules) VALUES (?, ?, ?)',
        ['rol-cajero', 'cajero', JSON.stringify(SYSTEM_ROLES.cajero)],
      );
      await tx.execute(
        'INSERT INTO pos_user_role (user_id, role_id) VALUES (?, ?)',
        [s.cashierId, 'rol-cajero'],
      );
    });
  }

  /**
   * Entra con el PIN del cajero. Devuelve el código de error, o `null` si
   * entró. `at` es la hora de la caja (para probar el bloqueo).
   */
  async signIn(pin: string, at = new Date()): Promise<string | null> {
    try {
      const session = await signIn(
        this.local.db,
        { now: () => at },
        this.setup.cashierId,
        pin,
      );
      return session.userId === this.setup.cashierId ? null : 'OTRO_USUARIO';
    } catch (error) {
      if (error instanceof SignInError) return error.code;
      throw error;
    }
  }

  /** Abre un turno si la caja ya los maneja y no hay uno, como lo haría el cajero. */
  private async ensureShift(): Promise<void> {
    const state = await shiftState(this.local.db);
    if (!state.enabled || state.shift) return;
    await openShift(
      this.local.db,
      { now: () => new Date() },
      { userId: this.setup.cashierId, openingCash: '100000' },
    );
  }

  /** Vende `quantity` unidades del producto de prueba, pagando con lo justo. */
  async sell(quantity: number): Promise<void> {
    await this.ensureShift();
    await completeSale(
      this.local.db,
      { terminalId: this.setup.terminalId, now: () => new Date() },
      {
        saleId: newId(),
        cashierId: this.setup.cashierId,
        lines: [
          { variantId: this.setup.variant.id, quantity: String(quantity) },
        ],
        payment: { paymentMethodId: this.setup.paymentMethod.id },
      },
    );
  }

  /**
   * Vende una gaseosa con IVA 19 % incluido y dos bolsas (INC por unidad).
   * Los impuestos salen de lo que la caja recibió por syncPull.
   */
  async sellTaxed(): Promise<void> {
    const taxed = this.setup.taxed;
    if (!taxed) throw new Error('La caja no tiene productos con impuestos');
    await this.ensureShift();
    await completeSale(
      this.local.db,
      { terminalId: this.setup.terminalId, now: () => new Date() },
      {
        saleId: newId(),
        cashierId: this.setup.cashierId,
        lines: [
          { variantId: taxed.gaseosaVariantId, quantity: '1' },
          { variantId: taxed.bolsaVariantId, quantity: '2' },
        ],
        payment: { paymentMethodId: this.setup.paymentMethod.id },
      },
    );
  }

  /**
   * Escanea los códigos de `setup.scanned` (código, empaque, etiqueta de
   * báscula) y los vende en una venta. Todo sale de la base local: sin red.
   */
  async sellScanned(): Promise<void> {
    const codes = this.setup.scanned;
    if (!codes) throw new Error('La caja no tiene códigos para escanear');
    await this.ensureShift();
    const lines = [];
    for (const code of codes) {
      const item = await resolveScan(this.local.db, code);
      lines.push({ variantId: item.variantId, quantity: item.quantity });
    }
    await completeSale(
      this.local.db,
      { terminalId: this.setup.terminalId, now: () => new Date() },
      {
        saleId: newId(),
        cashierId: this.setup.cashierId,
        lines,
        payment: { paymentMethodId: this.setup.paymentMethod.id },
      },
    );
  }

  query<T extends Record<string, string | number | null>>(
    sql: string,
    params: (string | number | null)[] = [],
  ): Promise<readonly T[]> {
    return this.local.db.transaction((tx) => tx.query<T>(sql, params));
  }

  async outboxStatus(): Promise<Record<string, number>> {
    const rows = await this.query<{
      status: string;
      needs_review: number;
      n: number;
    }>(
      'SELECT status, needs_review, COUNT(*) AS n FROM outbox GROUP BY status, needs_review',
    );
    return Object.fromEntries(
      rows.map((r) => [
        `${r.status}${r.needs_review ? ' (revisión)' : ''}`,
        r.n,
      ]),
    );
  }

  async pendingEvents(): Promise<number> {
    const [row] = await this.query<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE status <> 'APPLIED'",
    );
    return row?.n ?? 0;
  }

  close(): void {
    this.local.close();
  }
}
