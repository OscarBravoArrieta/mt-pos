import { Component, inject, InjectionToken, signal } from '@angular/core';
import {
  CASH_DRAWER_BRIDGE_KEY,
  type CashDrawerPort,
  type DrawerUserReason,
  type PrinterAdminUser,
  type PrinterInfo,
} from '@mt-pos/pos-hardware';
import { fromWindow, HARDWARE } from '../printers/printer-bridges';
import {
  DRAWER_USER_REASONS,
  drawerFailureMessage,
  drawerReasonLabel,
} from './cash-drawer-messages';

export const CASH_DRAWER = new InjectionToken<CashDrawerPort | null>(
  'CASH_DRAWER',
  {
    providedIn: 'root',
    factory: () => fromWindow<CashDrawerPort>(CASH_DRAWER_BRIDGE_KEY),
  },
);

const FIELD = 'rounded border border-border bg-surface px-3 py-2';

/**
 * Abrir el cajón sin una venta (docs/specs/hardware.md §6). Cada apertura pide
 * el PIN de quien abre y un motivo, y queda registrada antes de abrir.
 */
@Component({
  selector: 'pos-cash-drawer-page',
  template: `
    <main class="mx-auto flex min-h-screen max-w-md flex-col gap-6 p-6 pt-16">
      <h1 class="text-2xl font-semibold" i18n="Título@@pos.drawer.title">
        Abrir el cajón
      </h1>

      @if (!available) {
        <p i18n="Sin puente@@pos.drawer.browser">
          El cajón se abre desde la caja instalada en el equipo.
        </p>
      } @else {
        <div aria-live="polite">
          @if (error(); as text) {
            <p role="alert" class="rounded border border-border p-3">
              {{ text }}
            </p>
          } @else if (opened()) {
            <p
              role="status"
              class="rounded border border-border p-3"
              i18n="Confirmación@@pos.drawer.opened"
            >
              Cajón abierto. La apertura quedó registrada.
            </p>
          }
        </div>

        @if (loaded() && !drawers().length) {
          <p i18n="Sin cajón@@pos.drawer.none">
            Ninguna impresora de esta caja tiene un cajón conectado. Márquelo en
            Impresoras.
          </p>
        } @else if (loaded() && !users().length) {
          <p i18n="Sin usuarios@@pos.drawer.noUsers">
            Para abrir el cajón se necesita un usuario con PIN. Llegan a la caja
            al sincronizar con el servidor.
          </p>
        } @else if (loaded()) {
          <form class="flex flex-col gap-3" (submit)="open($event)">
            @if (drawers().length > 1) {
              <label for="drawer-printer" i18n="Etiqueta@@pos.drawer.which">
                Cajón
              </label>
              <select
                id="drawer-printer"
                name="printer"
                required
                [class]="field"
              >
                @for (printer of drawers(); track printer.id) {
                  <option [value]="printer.id">{{ printer.name }}</option>
                }
              </select>
            }
            <label for="drawer-reason" i18n="Etiqueta@@pos.drawer.reason">
              Motivo
            </label>
            <select
              id="drawer-reason"
              name="reason"
              required
              [class]="field"
              (change)="onReason($event)"
            >
              <option value="" i18n="Opción@@pos.drawer.chooseReason">
                Elija el motivo
              </option>
              @for (reason of reasons; track reason) {
                <option [value]="reason">{{ label(reason) }}</option>
              }
            </select>
            @if (needsNote()) {
              <label for="drawer-note" i18n="Etiqueta@@pos.drawer.note">
                ¿Cuál?
              </label>
              <input
                id="drawer-note"
                name="note"
                maxlength="200"
                autocomplete="off"
                required
                [class]="field"
              />
            }
            <label for="drawer-user" i18n="Etiqueta@@pos.drawer.user">
              Quién abre
            </label>
            <select id="drawer-user" name="user" required [class]="field">
              <option value="" i18n="Opción@@pos.drawer.chooseUser">
                Elija un usuario
              </option>
              @for (user of users(); track user.id) {
                <option [value]="user.id">{{ user.name }}</option>
              }
            </select>
            <label for="drawer-pin" i18n="Etiqueta@@pos.drawer.pin">
              PIN de caja
            </label>
            <input
              id="drawer-pin"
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
              class="rounded bg-accent px-4 py-2 font-semibold text-on-accent disabled:opacity-60"
              [disabled]="busy()"
              i18n="Botón@@pos.drawer.open"
            >
              Abrir cajón
            </button>
          </form>
        }
      }
    </main>
  `,
})
export class CashDrawerPage {
  private readonly hardware = inject(HARDWARE);
  private readonly drawer = inject(CASH_DRAWER);

  protected readonly field = FIELD;
  protected readonly reasons = DRAWER_USER_REASONS;
  protected readonly label = drawerReasonLabel;

  protected readonly available = this.hardware !== null && this.drawer !== null;
  protected readonly loaded = signal(false);
  protected readonly drawers = signal<readonly PrinterInfo[]>([]);
  protected readonly users = signal<readonly PrinterAdminUser[]>([]);
  protected readonly needsNote = signal(false);
  protected readonly busy = signal(false);
  protected readonly opened = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    void this.run(async (drawer) => {
      const printers = (await this.hardware?.listPrinters()) ?? [];
      const users = await drawer.users();
      if (!users.ok) {
        this.error.set(drawerFailureMessage(users.failure));
        return;
      }
      this.drawers.set(printers.filter((p) => p.opensDrawer));
      this.users.set(users.value);
      this.loaded.set(true);
    });
  }

  protected onReason(event: Event): void {
    this.needsNote.set((event.target as HTMLSelectElement).value === 'OTHER');
  }

  protected async open(event: Event): Promise<void> {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    await this.run(async (drawer) => {
      const result = await drawer.open({
        userId: text('user'),
        pin: text('pin'),
        printerId: text('printer') || (this.drawers()[0]?.id ?? ''),
        reason: text('reason') as DrawerUserReason,
        note: text('note') || null,
      });
      // El PIN no se queda escrito, acierte o no.
      (form.elements.namedItem('pin') as HTMLInputElement).value = '';
      if (!result.ok) {
        this.error.set(
          drawerFailureMessage(result.failure, result.lockedUntil),
        );
        return;
      }
      form.reset();
      this.needsNote.set(false);
      this.opened.set(true);
    });
  }

  /** Una acción a la vez: un doble toque no registra dos aperturas. */
  private async run(
    action: (drawer: CashDrawerPort) => Promise<void>,
  ): Promise<void> {
    if (this.busy() || !this.drawer || !this.hardware) return;
    this.busy.set(true);
    this.error.set(null);
    this.opened.set(false);
    try {
      await action(this.drawer);
    } catch {
      this.error.set(drawerFailureMessage('STORAGE'));
    } finally {
      this.busy.set(false);
    }
  }
}
