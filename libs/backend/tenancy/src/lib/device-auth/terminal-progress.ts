/**
 * Hasta dónde llegó una terminal según el servidor: el mayor `localSeq` que
 * recibió de ella (`ProcessedEvent`, en la base del tenant). Al emparejar, una
 * caja cuya base va atrás de ese número es una copia vieja (regla 6).
 *
 * Puerto estrecho: `DeviceAuthService` solo conoce el plano de control; la
 * base del tenant la abre esta librería (regla 7).
 */
import type { TenantPrismaService } from '../tenant-prisma.service';

export abstract class TerminalProgress {
  /** `null` si el servidor no ha recibido nada de esa terminal. */
  abstract lastConfirmedSeq(
    tenantId: string,
    terminalId: string,
  ): Promise<bigint | null>;
}

export class PrismaTerminalProgress extends TerminalProgress {
  constructor(private readonly tenants: TenantPrismaService) {
    super();
  }

  async lastConfirmedSeq(
    tenantId: string,
    terminalId: string,
  ): Promise<bigint | null> {
    // Cuenta todo lo recibido (también FAILED y REJECTED): esa caja ya usó
    // esos `localSeq`. Un conflicto `EVENT_FROM_OTHER_TERMINAL` solo queda en
    // `SyncConflict`, así que también cuenta. `TERMINAL_MISMATCH` no: guarda
    // la terminal que declaró otra caja, y contarlo podría rechazar por error
    // a la caja legítima.
    const prisma = await this.tenants.clientFor(tenantId);
    const [processed, conflicts] = await Promise.all([
      prisma.processedEvent.aggregate({
        where: { terminalId },
        _max: { localSeq: true },
      }),
      prisma.syncConflict.aggregate({
        where: {
          terminalId,
          NOT: { reason: { startsWith: 'TERMINAL_MISMATCH' } },
        },
        _max: { localSeq: true },
      }),
    ]);
    const values = [processed._max.localSeq, conflicts._max.localSeq].filter(
      (v): v is bigint => v !== null,
    );
    return values.length ? values.reduce((a, b) => (a > b ? a : b)) : null;
  }
}
