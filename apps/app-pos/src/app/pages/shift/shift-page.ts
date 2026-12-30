import { Component, inject, signal } from '@angular/core';
import type {
  ClosedShift,
  OpenShiftView,
  ShiftCountInput,
  ShiftPort,
  ShiftState,
} from '@mt-pos/pos-feature-sale/bridge';
import { DENOMINATIONS, formatAmount, parseAmount } from './money';
import { shiftFailureMessage } from './shift-messages';
import { SHIFT } from './shift-port';

const FIELD = 'rounded border border-border bg-surface px-3 py-2';

/**
 * Abrir y cerrar el turno de caja (docs/specs/turnos.md). El conteo es a
 * ciegas: lo esperado y la diferencia solo aparecen después de cerrar.
 */
@Component({
  selector: 'pos-shift-page',
  template: `
    <main class="mx-auto flex min-h-screen max-w-md flex-col gap-6 p-6 pt-16">
      <h1 class="text-2xl font-semibold" i18n="Título@@pos.shift.title">
        Turno de caja
      </h1>

      @if (!desk) {
        <p i18n="Sin puente@@pos.shift.browser">
          Los turnos se manejan desde la caja instalada en el equipo.
        </p>
      } @else {
        <div aria-live="polite">
          @if (error(); as text) {
            <p role="alert" class="rounded border border-border p-3">
              {{ text }}
            </p>
          }
          @if (closed(); as result) {
            <section
              role="status"
              class="flex flex-col gap-3 rounded border border-border p-3"
            >
              <p class="font-semibold" i18n="Confirmación@@pos.shift.closed">
                Turno cerrado
              </p>
              <table class="w-full text-sm">
                <thead>
                  <tr class="text-left">
                    <th scope="col" i18n="Columna@@pos.shift.method">Medio</th>
                    <th
                      scope="col"
                      class="text-right"
                      i18n="Columna@@pos.shift.expected"
                    >
                      Esperado
                    </th>
                    <th
                      scope="col"
                      class="text-right"
                      i18n="Columna@@pos.shift.counted"
                    >
                      Contado
                    </th>
                    <th
                      scope="col"
                      class="text-right"
                      i18n="Columna@@pos.shift.difference"
                    >
                      Diferencia
                    </th>
                  </tr>
                </thead>
                <tbody>
                  @for (line of result.lines; track line.paymentMethodId) {
                    <tr>
                      <th scope="row" class="text-left font-normal">
                        {{ line.name }}
                      </th>
                      <td class="text-right">{{ money(line.expected) }}</td>
                      <td class="text-right">{{ money(line.counted) }}</td>
                      <td class="text-right font-semibold">
                        {{ difference(line.difference) }}
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
              @if (hasMoved(result)) {
                <p class="text-sm" i18n="Totales@@pos.shift.moved">
                  En lo esperado ya cuentan las entradas de efectivo ({{
                    money(result.cashIn)
                  }}) y las salidas ({{ money(result.cashOut) }}).
                </p>
              }
            </section>
          }
        </div>

        @if (state(); as current) {
          @if (current.shift; as shift) {
            <p>
              <span i18n="Turno abierto@@pos.shift.openBy"
                >Turno abierto por {{ shift.openedByName }} desde
                {{ time(shift.openedAt) }}, con base de
                {{ money(shift.openingCash) }}.</span
              >
            </p>
            <form class="flex flex-col gap-3" (submit)="close($event, shift)">
              <h2
                class="text-lg font-semibold"
                i18n="Subtítulo@@pos.shift.count"
              >
                Contar y cerrar
              </h2>
              <p class="text-sm" i18n="Ayuda@@pos.shift.countHelp">
                Escriba lo que hay de cada medio de pago, y 0 si no hubo. En
                efectivo incluya la base. Un turno cerrado no se puede corregir.
              </p>
              @for (method of shift.methods; track method.id) {
                <label [for]="'count-' + method.id">{{ method.name }}</label>
                <input
                  [id]="'count-' + method.id"
                  [name]="'count-' + method.id"
                  inputmode="decimal"
                  autocomplete="off"
                  required
                  [class]="field"
                  (input)="clearDenominations(method.id)"
                />
                @if (method.isCash) {
                  <details class="rounded border border-border p-3">
                    <summary i18n="Ayuda@@pos.shift.denominations">
                      Contar por billetes y monedas
                    </summary>
                    <div
                      class="mt-3 grid grid-cols-2 items-center gap-2"
                      (input)="sumDenominations($event, method.id)"
                    >
                      @for (value of denominations; track value) {
                        <label [for]="'d-' + method.id + '-' + value">{{
                          money('' + value)
                        }}</label>
                        <input
                          [id]="'d-' + method.id + '-' + value"
                          [name]="'d-' + method.id + '-' + value"
                          type="number"
                          min="0"
                          max="1000000"
                          step="1"
                          [class]="field"
                        />
                      }
                    </div>
                  </details>
                }
              }
              <label for="shift-notes" i18n="Etiqueta@@pos.shift.notes">
                Nota (opcional)
              </label>
              <input
                id="shift-notes"
                name="notes"
                maxlength="500"
                autocomplete="off"
                [class]="field"
              />
              <label for="shift-user" i18n="Etiqueta@@pos.shift.closer">
                Quién cierra
              </label>
              <select id="shift-user" name="user" required [class]="field">
                <option value="" i18n="Opción@@pos.shift.chooseUser">
                  Elija un usuario
                </option>
                @for (user of current.users; track user.id) {
                  <option [value]="user.id">{{ user.name }}</option>
                }
              </select>
              <label for="shift-pin" i18n="Etiqueta@@pos.shift.pin">
                PIN de caja
              </label>
              <input
                id="shift-pin"
                name="pin"
                type="password"
                inputmode="numeric"
                autocomplete="off"
                maxlength="6"
                required
                [class]="field"
              />
              <button
                type="submit"
                [class]="button"
                [disabled]="busy()"
                i18n="Botón@@pos.shift.close"
              >
                Cerrar turno
              </button>
            </form>
          } @else if (!current.enabled) {
            <p i18n="Sin turnos@@pos.shift.disabled">
              Esta caja todavía no maneja turnos. Se activan solos al conectarse
              con el servidor.
            </p>
          } @else if (!current.users.length) {
            <p i18n="Sin usuarios@@pos.shift.noUsers">
              Para abrir un turno se necesita un usuario con PIN. Llegan a la
              caja al sincronizar con el servidor.
            </p>
          } @else {
            <form class="flex flex-col gap-3" (submit)="open($event)">
              <h2
                class="text-lg font-semibold"
                i18n="Subtítulo@@pos.shift.openTitle"
              >
                Abrir turno
              </h2>
              <label for="shift-user" i18n="Etiqueta@@pos.shift.opener">
                Quién abre
              </label>
              <select id="shift-user" name="user" required [class]="field">
                <option value="" i18n="Opción@@pos.shift.chooseUser">
                  Elija un usuario
                </option>
                @for (user of current.users; track user.id) {
                  <option [value]="user.id">{{ user.name }}</option>
                }
              </select>
              <label for="shift-cash" i18n="Etiqueta@@pos.shift.openingCash">
                Base de efectivo
              </label>
              <input
                id="shift-cash"
                name="cash"
                inputmode="decimal"
                autocomplete="off"
                placeholder="100.000"
                required
                [class]="field"
              />
              <label for="shift-pin" i18n="Etiqueta@@pos.shift.pin">
                PIN de caja
              </label>
              <input
                id="shift-pin"
                name="pin"
                type="password"
                inputmode="numeric"
                autocomplete="off"
                maxlength="6"
                required
                [class]="field"
              />
              <button
                type="submit"
                [class]="button"
                [disabled]="busy()"
                i18n="Botón@@pos.shift.open"
              >
                Abrir turno
              </button>
            </form>
          }
        }
      }
    </main>
  `,
})
export class ShiftPage {
  protected readonly desk = inject(SHIFT);

  protected readonly field = FIELD;
  protected readonly button =
    'rounded bg-accent px-4 py-2 font-semibold text-on-accent disabled:opacity-60';
  protected readonly denominations = DENOMINATIONS;
  protected readonly money = formatAmount;

  protected readonly state = signal<ShiftState | null>(null);
  protected readonly closed = signal<ClosedShift | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    void this.run((desk) => this.refresh(desk));
  }

  protected time(iso: string): string {
    return new Date(iso).toLocaleString('es-CO', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  }

  protected hasMoved({ cashIn, cashOut }: ClosedShift): boolean {
    return Number(cashIn) > 0 || Number(cashOut) > 0;
  }

  /** `Falta $ 500`, `Sobra $ 200` o `Cuadra`. */
  protected difference(value: string): string {
    if (/^-?0+(\.0+)?$/.test(value)) {
      return $localize`:Diferencia@@pos.shift.exact:Cuadra`;
    }
    const amount = formatAmount(value.replace('-', ''));
    return value.startsWith('-')
      ? $localize`:Diferencia@@pos.shift.short:Falta ${amount}:amount:`
      : $localize`:Diferencia@@pos.shift.over:Sobra ${amount}:amount:`;
  }

  /** Billetes contados por medio de pago; se borran si se escribe el total. */
  private counted: Record<string, Record<string, number>> = {};

  protected sumDenominations(event: Event, methodId: string): void {
    const box = event.currentTarget as HTMLElement;
    const entries = DENOMINATIONS.map((value): [string, number] => {
      const input = box.querySelector<HTMLInputElement>(
        `[name="d-${methodId}-${value}"]`,
      );
      return [String(value), Math.trunc(Number(input?.value)) || 0];
    }).filter(([, quantity]) => quantity > 0);
    this.counted[methodId] = Object.fromEntries(entries);
    const total = entries.reduce((sum, [v, q]) => sum + Number(v) * q, 0);
    const field = box
      .closest('form')
      ?.elements.namedItem(`count-${methodId}`) as HTMLInputElement;
    field.value = formatAmount(String(total)).replace('$ ', '');
  }

  protected clearDenominations(methodId: string): void {
    delete this.counted[methodId];
  }

  protected async open(event: Event): Promise<void> {
    event.preventDefault();
    const { form, text } = this.read(event);
    const openingCash = parseAmount(text('cash'));
    if (openingCash === null) {
      this.error.set(shiftFailureMessage('INVALID_AMOUNT'));
      return;
    }
    await this.run(async (desk) => {
      const result = await desk.open({
        userId: text('user'),
        pin: text('pin'),
        openingCash,
      });
      this.clearPin(form);
      if (!result.ok) {
        await this.fail(desk, result.failure, result.lockedUntil);
        return;
      }
      this.closed.set(null);
      await this.refresh(desk);
    });
  }

  protected async close(event: Event, shift: OpenShiftView): Promise<void> {
    event.preventDefault();
    const { form, text } = this.read(event);
    const counts: ShiftCountInput[] = [];
    for (const { id } of shift.methods) {
      const counted = parseAmount(text(`count-${id}`));
      if (counted === null) {
        this.error.set(shiftFailureMessage('INVALID_AMOUNT'));
        return;
      }
      counts.push({
        paymentMethodId: id,
        counted,
        denominations: this.counted[id] ?? null,
      });
    }
    await this.run(async (desk) => {
      const result = await desk.close({
        shiftId: shift.id,
        userId: text('user'),
        pin: text('pin'),
        counts,
        notes: text('notes') || null,
      });
      this.clearPin(form);
      if (!result.ok) {
        await this.fail(desk, result.failure, result.lockedUntil);
        return;
      }
      this.counted = {};
      this.closed.set(result.value);
      await this.refresh(desk);
    });
  }

  private read(event: Event) {
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    return {
      form,
      text: (name: string) => String(data.get(name) ?? '').trim(),
    };
  }

  /** El PIN no se queda escrito, acierte o no. */
  private clearPin(form: HTMLFormElement): void {
    (form.elements.namedItem('pin') as HTMLInputElement).value = '';
  }

  private async refresh(desk: ShiftPort): Promise<void> {
    const result = await desk.state();
    if (result.ok) this.state.set(result.value);
    else this.error.set(shiftFailureMessage(result.failure));
  }

  private async fail(
    desk: ShiftPort,
    ...failure: Parameters<typeof shiftFailureMessage>
  ): Promise<void> {
    this.error.set(shiftFailureMessage(...failure));
    // Lo que se ve quedó viejo: el turno o los medios de pago cambiaron.
    if (
      ['ALREADY_OPEN', 'NOT_OPEN', 'INVALID_COUNTS'].includes(failure[0] ?? '')
    ) {
      await this.refresh(desk);
    }
  }

  /** Una acción a la vez: un doble toque no cierra dos veces. */
  private async run(action: (desk: ShiftPort) => Promise<void>): Promise<void> {
    if (this.busy() || !this.desk) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await action(this.desk);
    } catch {
      this.error.set(shiftFailureMessage('STORAGE'));
    } finally {
      this.busy.set(false);
    }
  }
}
