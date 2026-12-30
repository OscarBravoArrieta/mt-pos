import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import {
  CASH_MOVEMENT_NOTE_MAX_LENGTH,
  CASH_MOVEMENT_REASONS,
  cashMovementNeedsNote,
  type CashMovementReason,
  type CashMovementType,
} from '@mt-pos/shared-contracts';
import type { ShiftState } from '@mt-pos/pos-feature-sale/bridge';
import { formatAmount, parseAmount } from '../shift/money';
import { shiftFailureMessage } from '../shift/shift-messages';
import { SHIFT } from '../shift/shift-port';
import { CashMovementAttempt } from './cash-movement-attempt';
import {
  movementFailureMessage,
  movementReasonLabel,
  movementSavedMessage,
  movementTypeMissingMessage,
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
          @if (attempt.sending()) {
            <p
              role="status"
              class="rounded border border-border p-3"
              i18n="Aviso@@pos.cash.sending"
            >
              Registrando el movimiento… No lo registre otra vez.
            </p>
          } @else if (error(); as text) {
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
            <form (submit)="save($event, shift.id)">
              <fieldset
                class="flex min-w-0 flex-col gap-3"
                [disabled]="attempt.sending()"
              >
                <fieldset class="flex gap-6">
                  <legend class="mb-2" i18n="Etiqueta@@pos.cash.type">
                    ¿Qué va a registrar?
                  </legend>
                  <label class="flex items-center gap-2">
                    <input
                      type="radio"
                      name="type"
                      value="CASH_IN"
                      required
                      [checked]="draft().type === 'CASH_IN'"
                      (change)="chooseType('CASH_IN')"
                    />
                    <span i18n="Opción@@pos.cash.in">Entrada</span>
                  </label>
                  <label class="flex items-center gap-2">
                    <input
                      type="radio"
                      name="type"
                      value="CASH_OUT"
                      required
                      [checked]="draft().type === 'CASH_OUT'"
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
                  [value]="draft().amount"
                  (input)="onText('amount', $event)"
                />
                <label for="cash-reason" i18n="Etiqueta@@pos.cash.reason">
                  Motivo
                </label>
                <select
                  id="cash-reason"
                  name="reason"
                  required
                  [class]="field"
                  [disabled]="draft().type === null"
                  (change)="onReason($event)"
                >
                  <option
                    value=""
                    [selected]="draft().reason === ''"
                    i18n="Opción@@pos.cash.chooseReason"
                  >
                    Elija el motivo
                  </option>
                  @for (option of reasons(); track option) {
                    <option
                      [value]="option"
                      [selected]="draft().reason === option"
                    >
                      {{ label(option) }}
                    </option>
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
                  [value]="draft().note"
                  (input)="onText('note', $event)"
                />
                <label for="cash-user" i18n="Etiqueta@@pos.cash.user">
                  Quién lo registra
                </label>
                <select
                  id="cash-user"
                  name="user"
                  required
                  [class]="field"
                  (change)="onText('userId', $event)"
                >
                  <option
                    value=""
                    [selected]="draft().userId === ''"
                    i18n="Opción@@pos.shift.chooseUser"
                  >
                    Elija un usuario
                  </option>
                  @for (user of current.users; track user.id) {
                    <option
                      [value]="user.id"
                      [selected]="draft().userId === user.id"
                    >
                      {{ user.name }}
                    </option>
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
                  i18n="Botón@@pos.cash.save"
                >
                  Registrar
                </button>
              </fieldset>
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
  protected readonly attempt = inject(CashMovementAttempt);
  protected readonly field = FIELD;
  protected readonly noteMax = CASH_MOVEMENT_NOTE_MAX_LENGTH;
  protected readonly label = movementReasonLabel;

  protected readonly state = signal<ShiftState | null>(null);
  protected readonly draft = this.attempt.draft;
  protected readonly reasons = computed<readonly CashMovementReason[]>(() => {
    const { type } = this.draft();
    return type ? CASH_MOVEMENT_REASONS[type] : [];
  });
  protected readonly needsNote = computed(() => {
    const { reason } = this.draft();
    return reason === '' || cashMovementNeedsNote(reason);
  });

  /** Error de esta pantalla: al leer el turno o antes de enviar. */
  private readonly pageError = signal<string | null>(null);
  protected readonly error = computed(() => {
    const own = this.pageError();
    const outcome = this.attempt.outcome();
    if (own || !outcome || outcome.saved) return own;
    return movementFailureMessage(outcome.failure, outcome.lockedUntil);
  });
  protected readonly saved = computed(() => {
    const outcome = this.attempt.outcome();
    if (!outcome?.saved) return null;
    const { type, amount, drawer } = outcome;
    return movementSavedMessage(type, formatAmount(amount), drawer);
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.attempt.leave());
    void this.refresh();
  }

  protected chooseType(type: CashMovementType): void {
    this.attempt.edit({ type, reason: '' });
  }

  protected onReason(event: Event): void {
    const reason = valueOf(event) as CashMovementReason | '';
    this.attempt.edit({ reason });
  }

  protected onText(name: 'amount' | 'note' | 'userId', event: Event): void {
    this.attempt.edit({ [name]: valueOf(event) });
  }

  protected async save(event: Event, shiftId: string): Promise<void> {
    event.preventDefault();
    if (!this.desk || this.attempt.sending()) return;
    const { type, reason, note, userId, ...draft } = this.draft();
    const amount = parseAmount(draft.amount.trim());
    this.pageError.set(null);
    if (type === null) {
      this.pageError.set(movementTypeMissingMessage());
      return;
    }
    if (amount === null || reason === '') {
      this.pageError.set(
        movementFailureMessage(
          amount === null ? 'INVALID_AMOUNT' : 'INVALID_MOVEMENT',
        ),
      );
      return;
    }
    // El PIN no se queda escrito, acierte o no.
    const input = (event.target as HTMLFormElement).elements.namedItem(
      'pin',
    ) as HTMLInputElement;
    const pin = input.value.trim();
    input.value = '';
    await this.attempt.send(this.desk, {
      shiftId,
      userId,
      pin,
      type,
      amount,
      reason,
      note: note.trim() || null,
    });
    const outcome = this.attempt.outcome();
    if (outcome?.saved === false && outcome.failure === 'NOT_OPEN') {
      await this.refresh();
    }
  }

  private async refresh(): Promise<void> {
    if (!this.desk) return;
    try {
      const result = await this.desk.state();
      if (result.ok) this.state.set(result.value);
      else this.pageError.set(shiftFailureMessage(result.failure));
    } catch {
      this.pageError.set(shiftFailureMessage('STORAGE'));
    }
  }
}

function valueOf(event: Event): string {
  return (event.target as HTMLInputElement | HTMLSelectElement).value;
}
