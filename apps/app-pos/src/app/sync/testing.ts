import { PairingResult, SyncBridge, SyncStatus } from '@mt-pos/pos-sync';

/** Estado base para pruebas: caja emparejada y al día. */
export function syncStatus(overrides: Partial<SyncStatus> = {}): SyncStatus {
  return {
    paired: true,
    enrolled: true,
    ready: true,
    terminalId: '01a26601-0a0f-77db-bc4d-000000000001',
    pending: 0,
    needsReview: 0,
    lastSyncAt: '2026-12-11T15:00:00.000Z',
    online: true,
    problem: null,
    ...overrides,
  };
}

/** Puente falso que imita al preload de Electron. */
export class FakeSyncBridge implements SyncBridge {
  current = syncStatus();
  pairResult: PairingResult = { ok: true, terminalId: 'T-1' };
  readonly pairedCodes: string[] = [];

  status(): Promise<SyncStatus> {
    return Promise.resolve(this.current);
  }

  pair(code: string): Promise<PairingResult> {
    this.pairedCodes.push(code);
    if (this.pairResult.ok) {
      this.current = syncStatus({ terminalId: this.pairResult.terminalId });
    }
    return Promise.resolve(this.pairResult);
  }
}
