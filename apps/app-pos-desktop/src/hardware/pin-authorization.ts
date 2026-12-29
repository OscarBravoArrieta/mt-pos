import type { PrinterUnlockFailure } from '@mt-pos/pos-hardware';
import { authorize, SignInError } from '@mt-pos/pos-feature-sale';
import type { LocalDatabase } from '@mt-pos/pos-sync';

/** `authorize` con el rechazo como resultado; `null` si autoriza. */
export async function authorizeWithPin(
  db: LocalDatabase,
  request: Parameters<typeof authorize>[2],
): Promise<{
  readonly failure: PrinterUnlockFailure;
  readonly lockedUntil?: string;
} | null> {
  try {
    await authorize(db, { now: () => new Date() }, request);
    return null;
  } catch (error) {
    if (!(error instanceof SignInError)) throw error;
    return { failure: error.code, lockedUntil: error.detail?.lockedUntil };
  }
}
