import { Component, computed, inject, signal } from '@angular/core';
import {
  CASH_MOVEMENT_NOTE_MAX_LENGTH,
  CASH_MOVEMENT_REASONS,
  cashMovementNeedsNote,
  type CashMovementReason,
  type CashMovementType,
} from '@mt-pos/shared-contracts';
import { newId } from '@mt-pos/shared-domain';
import type { ShiftPort, ShiftState } from '@mt-pos/pos-feature-sale/bridge';
import { formatAmount, parseAmount } from '../shift/money';
import { shiftFailureMessage } from '../shift/shift-messages';
import { SHIFT } from '../shift/shift-port';
import {
  movementReasonLabel,
  movementSavedMessage,
} from './cash-movement-messages';

const FIELD = 'rounded border border-border bg-surface px-3 py-2';

/**
 * Entradas y salidas de efectivo del turno abierto (docs/specs/turnos.md §3).
 * Nunca muestra cuánto debería haber en la caja: el conteo es a ciegas.
 */
@Component({
  selector: 'pos-cash-movement-page',
  template: `
    <main class="mx-auto flex min-h-screen max-w-md flex-col gap-6 p-6 pt-16">
      <h1 class="text-2xl font-semibold" i18n="Título@@pos.cash.title">
        Entradas y salidas de efectivo
      </h1>

      @if (!desk) {
        <p i18n="Sin puente@@pos.cash.browser">
          El efectivo se registra desde la caja instalada en el equipo.
        </p>
      } @else {
        <div aria-live="polite">
          @if (error(); as text) {
            <p role="alert" class="rounded border border-border p-3">
              {{ text }}
            </p>
          } @else if (saved(); as text) {
            <p role="status" class="rounded border border-border p-3">
              {{ text }}
            </p>
          }
        </div>

        @if (state(); as current) {
          @if (current.shift; as shift) {
            <p i18n="Turno abierto@@pos.cash.shift">
              Queda en el turno de {{ shift.openedByName }}.
            </p>
            <form class="flex flex-col gap-3" (submit)="save($event, shift.id)">
              <fieldset class="flex gap-6">
                <legend class="mb-2" i18n="Etiqueta@@pos.cash.type">
                  ¿Qué va a registrar?
                </legend>
                <label class="flex items-center gap-2">
                  <input
                    type="radio"
                    name="type"
                    value="CASH_IN"
                    [checked]="type() === 'CASH_IN'"
                    (change)="chooseType('CASH_IN')"
                  />
                  <span i18n="Opción@@pos.cash.in">Entrada</span>
                </label>
                <label class="flex items-center gap-2">
                  <input
                    type="radio"
                    name="type"
                    value="CASH_OUT"
                    [checked]="type() === 'CASH_OUT'"
                    (change)="chooseType('CASH_OUT')"
                  />
                  <span i18n="Opción@@pos.cash.out">Salida</span>
                </label>
              </fieldset>
              <label for="cash-amount" i18n="Etiqueta@@pos.cash.amount">
                Valor
              </label>
              <input
                id="cash-amount"
                name="amount"
                inputmode="decimal"
                autocomplete="off"
                placeholder="50.000"
                required
                [class]="field"
              />
              <label for="cash-reason" i18n="Etiqueta@@pos.cash.reason">
                Motivo
              </label>
              <select
                id="cash-reason"
                name="reason"
                required
                [class]="field"
                [value]="reason()"
                (change)="onReason($event)"
              >
                <option value="" i18n="Opción@@pos.cash.chooseReason">
                  Elija el motivo
                </option>
                @for (option of reasons(); track option) {
                  <option [value]="option">{{ label(option) }}</option>
                }
              </select>
              <label for="cash-note">
                @if (needsNote()) {
                  <span i18n="Etiqueta@@pos.cash.note"
                    >Nota: a quién o por qué</span
                  >
                } @else {
                  <span i18n="Etiqueta@@pos.cash.noteOptional"
                    >Nota (opcional)</span
                  >
                }
              </label>
              <input
                id="cash-note"
                name="note"
                autocomplete="off"
                [attr.maxlength]="noteMax"
                [required]="needsNote()"
                [class]="field"
              />
              <label for="cash-user" i18n="Etiqueta@@pos.cash.user">
                Quién lo registra
              </label>
              <select id="cash-user" name="user" required [class]="field">
                <option value="" i18n="Opción@@pos.shift.chooseUser">
                  Elija un usuario
                </option>
                @for (user of current.users; track user.id) {
                  <option [value]="user.id">{{ user.name }}</option>
                }
              </select>
              <label for="cash-pin" i18n="Etiqueta@@pos.shift.pin">
                PIN de caja
              </label>
              <input
                id="cash-pin"
                name="pin"
                type="password"
                inputmode="numeric"
                autocomplete="off"
                maxlength="6"
                required
                [class]="field"
              />
              <p class="text-sm" i18n="Ayuda@@pos.cash.help">
                No se puede editar ni borrar. Un error se corrige con el
                movimiento contrario.
              </p>
              <button
                type="submit"
                class="rounded bg-accent px-4 py-2 font-semibold text-on-accent disabled:opacity-60"
                [disabled]="busy()"
                i18n="Botón@@pos.cash.save"
              >
                Registrar
              </button>
            </form>
          } @else {
            <p i18n="Sin turno@@pos.cash.noShift">
              Para registrar entradas o salidas, primero abra un turno.
            </p>
          }
        }
      }
    </main>
  `,
})
export class CashMovementPage {
  protected readonly desk = inject(SHIFT);
  protected readonly field = FIELD;
  protected readonly noteMax = CASH_MOVEMENT_NOTE_MAX_LENGTH;
  protected readonly label = movementReasonLabel;

  protected readonly state = signal<ShiftState | null>(null);
  protected readonly type = signal<CashMovementType>('CASH_OUT');
  protected readonly reason = signal<CashMovementReason | ''>('');
  protected readonly reasons = computed<readonly CashMovementReason[]>(
    () => CASH_MOVEMENT_REASONS[this.type()],
  );
  protected readonly needsNote = computed(() => {
    const reason = this.reason();
    return reason === '' || cashMovementNeedsNote(reason);
  });
  protected readonly busy = signal(false);
  protected readonly saved = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  /**
   * Nace antes de enviar y se conserva hasta saber que quedó guardado: si la
   * respuesta se pierde, el reintento no registra otro movimiento (regla 3).
   */
  private movementId = newId();

  constructor() {
    void this.run((desk) => this.refresh(desk));
  }

  protected chooseType(type: CashMovementType): void {
    this.type.set(type);
    this.reason.set('');
  }

  protected onReason(event: Event): void {
    this.reason.set(
      (event.target as HTMLSelectElement).value as CashMovementReason | '',
    );
  }

  protected async save(event: Event, shiftId: string): Promise<void> {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const amount = parseAmount(text('amount'));
    const type = this.type();
    const reason = this.reason();
    await this.run(async (desk) => {
      if (amount === null) {
        this.error.set(shiftFailureMessage('INVALID_AMOUNT'));
        return;
      }
      if (reason === '') {
        this.error.set(shiftFailureMessage('INVALID_MOVEMENT'));
        return;
      }
      // El PIN no se queda escrito, acierte o no.
      (form.elements.namedItem('pin') as HTMLInputElement).value = '';
      const result = await desk.move({
        movementId: this.movementId,
        shiftId,
        userId: text('user'),
        pin: text('pin'),
        type,
        amount,
        reason,
        note: text('note') || null,
      });
      if (!result.ok) {
        this.error.set(shiftFailureMessage(result.failure, result.lockedUntil));
        // El siguiente intento ya es otro movimiento.
        if (result.failure === 'ALREADY_RECORDED') this.movementId = newId();
        if (result.failure === 'NOT_OPEN') await this.refresh(desk);
        return;
      }
      this.movementId = newId();
      form.reset();
      this.chooseType(type);
      this.saved.set(
        movementSavedMessage(type, formatAmount(amount), result.value.drawer),
      );
    });
  }

  private async refresh(desk: ShiftPort): Promise<void> {
    const result = await desk.state();
    if (result.ok) this.state.set(result.value);
    else this.error.set(shiftFailureMessage(result.failure));
  }

  /** Una acción a la vez: un doble toque no registra dos movimientos. */
  private async run(action: (desk: ShiftPort) => Promise<void>): Promise<void> {
    if (this.busy() || !this.desk) return;
    this.busy.set(true);
    this.error.set(null);
    this.saved.set(null);
    try {
      await action(this.desk);
    } catch {
      this.error.set(shiftFailureMessage('STORAGE'));
    } finally {
      this.busy.set(false);
    }
  }
}
