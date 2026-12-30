import type { LocalTransaction } from '@mt-pos/pos-sync';

export type OpenShiftRow = {
  id: string;
  opened_by: string;
  opened_at: string;
  opening_cash: string;
  cash_method_id: string | null;
};

/** El turno abierto de la caja, o `null`. */
export async function openShiftIn(
  tx: LocalTransaction,
): Promise<OpenShiftRow | null> {
  const [row] = await tx.query<OpenShiftRow>(
    `SELECT id, opened_by, opened_at, opening_cash, cash_method_id
       FROM cash_shift WHERE closed_at IS NULL`,
    [],
  );
  return row ?? null;
}
