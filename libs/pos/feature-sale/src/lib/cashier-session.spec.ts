// Entrada del cajero con PIN contra SQLite real (node:sqlite) con las
// migraciones locales del disco. Sin red (regla 1).
import type { DatabaseSync } from 'node:sqlite';
import {
  openNodeLocalDatabase,
  seedPosUser,
} from '@mt-pos/pos-local-db/testing';
import { canOn, hashPin, SYSTEM_ROLES } from '@mt-pos/shared-authz';
import { newId } from '@mt-pos/shared-domain';
import {
  FIRST_LOCKOUT_MS,
  SignInError,
  authorize,
  listPosUsers,
  signIn,
  type SignInErrorCode,
} from './cashier-session';
import { SaleError, completeSale } from './complete-sale';

const ANA = '0193a3e0-0000-7000-8000-00000000d101';
const LUIS = '0193a3e0-0000-7000-8000-00000000d102';
const SIN_PIN = '0193a3e0-0000-7000-8000-00000000d103';
const RETIRADA = '0193a3e0-0000-7000-8000-00000000d104';
const SIN_ROL = '0193a3e0-0000-7000-8000-00000000d105';

/** Parámetros bajos: el hash guarda los suyos y la caja los respeta. */
const FAST = { log2N: 10, r: 8, p: 1 };

let anaHash: string;
let luisHash: string;
beforeAll(async () => {
  anaHash = await hashPin('482913', FAST);
  luisHash = await hashPin('305871', FAST);
});

function setup() {
  const { db, raw } = openNodeLocalDatabase();
  seedPosUser(raw, {
    id: ANA,
    name: 'Ana Cajera',
    rules: SYSTEM_ROLES.cajero,
    pinHash: anaHash,
  });
  seedPosUser(raw, {
    id: LUIS,
    name: 'Luis Supervisor',
    rules: SYSTEM_ROLES.supervisor,
    pinHash: luisHash,
  });
  seedPosUser(raw, {
    id: SIN_PIN,
    name: 'Sin PIN',
    rules: SYSTEM_ROLES.cajero,
  });
  seedPosUser(raw, {
    id: RETIRADA,
    name: 'Retirada',
    rules: SYSTEM_ROLES.cajero,
    pinHash: anaHash,
    active: false,
  });
  raw
    .prepare('INSERT INTO pos_user (id, name, pin_hash) VALUES (?, ?, ?)')
    .run(SIN_ROL, 'Sin rol', anaHash);
  let now = new Date('2026-12-14T15:00:00.000Z');
  return {
    db,
    raw,
    clock: { now: () => now },
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

async function errorOf(
  run: Promise<unknown>,
): Promise<SignInError | 'NO_ERROR'> {
  try {
    await run;
    return 'NO_ERROR';
  } catch (error) {
    if (error instanceof SignInError) return error;
    throw error;
  }
}
const codeOf = async (run: Promise<unknown>) => {
  const e = await errorOf(run);
  return e === 'NO_ERROR' ? e : e.code;
};

describe('listPosUsers', () => {
  it('lista por nombre a quienes pueden entrar: activos y con PIN', async () => {
    const { db } = setup();
    expect(await listPosUsers(db)).toEqual([
      { id: ANA, name: 'Ana Cajera' },
      { id: LUIS, name: 'Luis Supervisor' },
      { id: SIN_ROL, name: 'Sin rol' },
    ]);
  });
});

describe('signIn', () => {
  it('con el PIN correcto entra con los permisos de su rol', async () => {
    const { db, clock } = setup();
    const session = await signIn(db, clock, ANA, '482913');
    expect(session.userId).toBe(ANA);
    expect(session.name).toBe('Ana Cajera');
    expect(canOn(session.ability, 'create', 'Sale', { cashierId: ANA })).toBe(
      true,
    );
    expect(canOn(session.ability, 'create', 'Sale', { cashierId: LUIS })).toBe(
      false,
    );
    expect(canOn(session.ability, 'void', 'Sale', { cashierId: ANA })).toBe(
      false,
    );
  });

  it.each<[string, string, string, SignInErrorCode]>([
    ['PIN errado', ANA, '482914', 'WRONG_PIN'],
    ['usuario sin PIN', SIN_PIN, '482913', 'NO_PIN'],
    ['usuario inactivo', RETIRADA, '482913', 'UNKNOWN_USER'],
    [
      'usuario desconocido',
      '0193a3e0-0000-7000-8000-00000000d1ff',
      '482913',
      'UNKNOWN_USER',
    ],
  ])('%s', async (_name, userId, pin, expected) => {
    const { db, clock } = setup();
    expect(await codeOf(signIn(db, clock, userId, pin))).toBe(expected);
  });

  it('5 PIN errados bloquean 5 minutos; el siguiente bloqueo dura 10', async () => {
    const { db, clock, advance } = setup();
    for (let left = 4; left >= 1; left--) {
      const e = await errorOf(signIn(db, clock, ANA, '000001'));
      expect(e).toMatchObject({ code: 'WRONG_PIN', detail: { left } });
    }
    expect(await errorOf(signIn(db, clock, ANA, '000001'))).toMatchObject({
      code: 'LOCKED',
      detail: { lockedUntil: '2026-12-14T15:05:00.000Z' },
    });
    // Bloqueado, ni el PIN correcto entra.
    expect(await codeOf(signIn(db, clock, ANA, '482913'))).toBe('LOCKED');

    advance(FIRST_LOCKOUT_MS);
    for (let i = 0; i < 4; i++) {
      expect(await codeOf(signIn(db, clock, ANA, '000001'))).toBe('WRONG_PIN');
    }
    expect(await errorOf(signIn(db, clock, ANA, '000001'))).toMatchObject({
      code: 'LOCKED',
      detail: { lockedUntil: '2026-12-14T15:15:00.000Z' },
    });
  });

  it('intentos en paralelo no borran el bloqueo que fijó otro', async () => {
    const { db, clock } = setup();
    // Los 6 leen pin_attempt antes de que alguno escriba su falla.
    const codes = await Promise.all(
      Array.from({ length: 6 }, () => codeOf(signIn(db, clock, ANA, '000001'))),
    );
    expect(codes.filter((c) => c === 'LOCKED')).toHaveLength(2);
    expect(await codeOf(signIn(db, clock, ANA, '482913'))).toBe('LOCKED');
  });

  it('el bloqueo es por usuario, y un PIN correcto reinicia la cuenta', async () => {
    const { db, clock } = setup();
    for (let i = 0; i < 4; i++) {
      await errorOf(signIn(db, clock, ANA, '000001'));
    }
    // Otro usuario no se ve afectado.
    await expect(signIn(db, clock, LUIS, '305871')).resolves.toBeDefined();
    await expect(signIn(db, clock, ANA, '482913')).resolves.toBeDefined();
    // Tras entrar, vuelve a tener 5 intentos.
    expect(await errorOf(signIn(db, clock, ANA, '000001'))).toMatchObject({
      detail: { left: 4 },
    });
  });

  it('un usuario sin rol entra, pero no puede vender', async () => {
    const { db, clock } = setup();
    const session = await signIn(db, clock, SIN_ROL, '482913');
    expect(
      canOn(session.ability, 'create', 'Sale', { cashierId: SIN_ROL }),
    ).toBe(false);
  });

  it('un rol con reglas que la caja no entiende se ignora', async () => {
    const { db, raw, clock } = setup();
    raw
      .prepare('INSERT INTO pos_role (id, name, rules) VALUES (?, ?, ?)')
      .run(
        'rol-raro',
        'raro',
        JSON.stringify([{ action: 'fly', subject: 'Sale' }]),
      );
    raw
      .prepare('INSERT INTO pos_user_role (user_id, role_id) VALUES (?, ?)')
      .run(ANA, 'rol-raro');
    const session = await signIn(db, clock, ANA, '482913');
    // Conserva lo de su rol válido.
    expect(canOn(session.ability, 'create', 'Sale', { cashierId: ANA })).toBe(
      true,
    );
  });
});

describe('authorize', () => {
  it('el supervisor autoriza con su PIN lo que el cajero no puede', async () => {
    const { db, clock } = setup();
    expect(
      await authorize(db, clock, {
        supervisorId: LUIS,
        pin: '305871',
        action: 'void',
        subject: 'Sale',
        fields: { cashierId: ANA },
      }),
    ).toEqual({ authorizedBy: LUIS });
  });

  it('un cajero no autoriza, y un PIN errado cuenta como intento', async () => {
    const { db, clock } = setup();
    expect(
      await codeOf(
        authorize(db, clock, {
          supervisorId: ANA,
          pin: '482913',
          action: 'void',
          subject: 'Sale',
        }),
      ),
    ).toBe('NOT_ALLOWED');
    expect(
      await errorOf(
        authorize(db, clock, {
          supervisorId: LUIS,
          pin: '000001',
          action: 'void',
          subject: 'Sale',
        }),
      ),
    ).toMatchObject({ code: 'WRONG_PIN', detail: { left: 4 } });
  });
});

describe('completeSale exige un cajero con permiso', () => {
  function enroll(raw: DatabaseSync) {
    raw
      .prepare(
        'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
      )
      .run(
        '0193a3e0-0000-7000-8000-00000000d201',
        '0193a3e0-0000-7000-8000-00000000d202',
        '0193a3e0-0000-7000-8000-00000000d203',
      );
    raw
      .prepare(
        "INSERT INTO sync_state (id, terminal_id, online, clock_skew_ms, initial_pull_at) VALUES (1, ?, 1, 0, '2026-12-01T00:00:00.000Z')",
      )
      .run('0193a3e0-0000-7000-8000-00000000d201');
  }

  it.each([
    ['un usuario sin rol', SIN_ROL],
    ['un usuario inactivo', RETIRADA],
    ['un id que no está en la caja', '0193a3e0-0000-7000-8000-00000000d1ff'],
  ])('%s no vende, y no se escribe nada', async (_name, cashierId) => {
    const { db, raw } = setup();
    enroll(raw);
    const error = await completeSale(
      db,
      {
        terminalId: '0193a3e0-0000-7000-8000-00000000d201',
        now: () => new Date('2026-12-14T15:00:00Z'),
      },
      {
        saleId: newId(),
        cashierId,
        lines: [{ variantId: ANA, quantity: '1' }],
        payment: { paymentMethodId: ANA },
      },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SaleError);
    expect((error as SaleError).code).toBe('CASHIER_NOT_ALLOWED');
    expect(raw.prepare('SELECT COUNT(*) AS n FROM sale').get()).toEqual({
      n: 0,
    });
    expect(raw.prepare('SELECT COUNT(*) AS n FROM outbox').get()).toEqual({
      n: 0,
    });
  });
});
