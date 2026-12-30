import { Injectable, signal } from '@angular/core';
import type {
  CashMovementReason,
  CashMovementType,
} from '@mt-pos/shared-contracts';
import type {
  CashMovementRequest,
  CashMovementSaved,
  ShiftFailure,
  ShiftPort,
} from '@mt-pos/pos-feature-sale/bridge';
import { newId } from '@mt-pos/shared-domain';

/** Lo escrito en el formulario, sin el PIN. */
export interface CashMovementDraft {
  readonly type: CashMovementType | null;
  readonly amount: string;
  readonly reason: CashMovementReason | '';
  readonly note: string;
  readonly userId: string;
}

export type CashMovementOutcome =
  | {
      readonly saved: true;
      readonly type: CashMovementType;
      readonly amount: string;
      readonly drawer: CashMovementSaved['drawer'];
    }
  | {
      readonly saved: false;
      readonly failure: ShiftFailure;
      readonly lockedUntil?: string;
    };

const EMPTY: CashMovementDraft = {
  type: null,
  amount: '',
  reason: '',
  note: '',
  userId: '',
};

/**
 * El movimiento que se está registrando. Vive en la aplicación y no en la
 * pantalla: si el cajero la cambia mientras se guarda, al volver ve en qué
 * quedó y no lo registra dos veces (regla 3; docs/specs/turnos.md §3).
 */
@Injectable({ providedIn: 'root' })
export class CashMovementAttempt {
  readonly draft = signal<CashMovementDraft>(EMPTY);
  readonly sending = signal(false);
  readonly outcome = signal<CashMovementOutcome | null>(null);

  /**
   * Nace antes de enviar y se conserva hasta saber que quedó guardado: el
   * reintento de una respuesta perdida no registra otro movimiento.
   */
  private movementId = newId();
  /** Se envió y no se sabe si quedó guardado. */
  private uncertain = false;

  edit(patch: Partial<CashMovementDraft>): void {
    this.draft.update((draft) => ({ ...draft, ...patch }));
  }

  /** Un envío a la vez: un doble toque no registra dos movimientos. */
  async send(
    desk: ShiftPort,
    request: Omit<CashMovementRequest, 'movementId'>,
  ): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    this.outcome.set(null);
    try {
      const result = await desk.move({
        ...request,
        movementId: this.movementId,
      });
      if (result.ok) {
        const { type, amount } = request;
        this.renew();
        this.draft.set(EMPTY);
        this.outcome.set({
          saved: true,
          type,
          amount,
          drawer: result.value.drawer,
        });
        return;
      }
      const { failure, lockedUntil } = result;
      if (failure === 'STORAGE') this.uncertain = true;
      // La caja los responde después de buscar el id: no quedó guardado.
      if (failure === 'NOT_OPEN' || failure === 'NO_CASH_METHOD') {
        this.uncertain = false;
      }
      // El siguiente intento ya es otro movimiento.
      if (failure === 'ALREADY_RECORDED') this.renew();
      this.outcome.set({ saved: false, failure, lockedUntil });
    } catch {
      this.uncertain = true;
      this.outcome.set({ saved: false, failure: 'STORAGE' });
    } finally {
      this.sending.set(false);
    }
  }

  /**
   * El cajero salió de la pantalla. Lo que ya vio resuelto se olvida; un envío
   * en curso o sin respuesta segura se conserva con su id.
   */
  leave(): void {
    if (this.sending() || this.uncertain) return;
    this.draft.set(EMPTY);
    this.outcome.set(null);
  }

  private renew(): void {
    this.movementId = newId();
    this.uncertain = false;
  }
}
