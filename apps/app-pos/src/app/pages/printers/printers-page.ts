import { Component, computed, inject, OnDestroy, signal } from '@angular/core';
import {
  PRINTER_PROFILES,
  type PrinterAdminResult,
  type PrinterAdminUser,
  type PrinterDraft,
  type PrinterInfo,
  type PrinterSettings,
  renderReceipt,
} from '@mt-pos/pos-hardware';
import { HARDWARE, PRINTER_ADMIN } from './printer-bridges';
import {
  printerAdminMessage,
  profileLabel,
  testPrintMessage,
  testReceipt,
} from './printer-messages';

const FIELD = 'rounded border border-border bg-surface px-3 py-2';
const PRIMARY =
  'rounded bg-accent px-4 py-2 font-semibold text-on-accent disabled:opacity-60';
const SECONDARY =
  'rounded border border-border bg-surface px-3 py-2 text-sm font-semibold disabled:opacity-60';

/**
 * Impresoras de la caja (docs/specs/hardware.md §5). La lista y la prueba de
 * impresión están abiertas; ver direcciones y cambiar algo pide el PIN de
 * alguien con permiso. Quien valida es el proceso principal, no esta pantalla.
 */
@Component({
  selector: 'pos-printers-page',
  template: `
    <main class="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 p-6 pt-16">
      <h1 class="text-2xl font-semibold" i18n="Título@@pos.printers.title">
        Impresoras
      </h1>

      @if (!available) {
        <p i18n="Sin puente@@pos.printers.browser">
          Las impresoras se configuran desde la caja instalada en el equipo.
        </p>
      } @else {
        <div aria-live="polite">
          @if (error(); as text) {
            <p role="alert" class="rounded border border-border p-3">
              {{ text }}
            </p>
          } @else if (notice(); as text) {
            <p role="status" class="rounded border border-border p-3">
              {{ text }}
            </p>
          }
        </div>

        @if (missingReceipt()) {
          <p i18n="Aviso@@pos.printers.noReceipt">
            Ninguna impresora está marcada para los tiquetes. Edite una y
            márquela.
          </p>
        }

        <ul class="flex flex-col gap-3">
          @for (printer of printers(); track printer.id) {
            <li
              class="flex flex-col gap-3 rounded border border-border bg-surface-raised p-4"
            >
              <div>
                <h2 class="font-semibold">{{ printer.name }}</h2>
                <p class="text-sm">
                  {{ label(printer.profile) }}
                  @if (printer.receipt) {
                    · <span i18n="Marca@@pos.printers.isReceipt">Tiquetes</span>
                  }
                  @if (printer.opensDrawer) {
                    ·
                    <span i18n="Marca@@pos.printers.hasDrawer"
                      >Abre el cajón</span
                    >
                  }
                </p>
                @if (addressOf(printer.id); as address) {
                  <p class="font-mono text-sm">{{ address }}</p>
                }
              </div>
              <div class="flex flex-wrap gap-2">
                <button
                  type="button"
                  [class]="secondary"
                  [disabled]="busy()"
                  (click)="printTest(printer)"
                  i18n="Botón@@pos.printers.test"
                >
                  Imprimir prueba
                </button>
                @if (session()) {
                  @if (printer.opensDrawer) {
                    <button
                      type="button"
                      [class]="secondary"
                      [disabled]="busy()"
                      (click)="openDrawer(printer.id)"
                      i18n="Botón@@pos.printers.openDrawer"
                    >
                      Abrir cajón
                    </button>
                  }
                  @if (editable(printer.id)) {
                    <button
                      type="button"
                      [class]="secondary"
                      [disabled]="busy()"
                      (click)="edit(printer.id)"
                      i18n="Botón@@pos.printers.edit"
                    >
                      Editar
                    </button>
                  }
                  @if (removing() === printer.id) {
                    <button
                      type="button"
                      [class]="secondary"
                      [disabled]="busy()"
                      (click)="remove(printer.id)"
                      i18n="Botón@@pos.printers.confirmRemove"
                    >
                      Sí, quitarla
                    </button>
                    <button
                      type="button"
                      [class]="secondary"
                      (click)="removing.set(null)"
                      i18n="Botón@@pos.printers.keep"
                    >
                      Conservar
                    </button>
                  } @else {
                    <button
                      type="button"
                      [class]="secondary"
                      [disabled]="busy()"
                      (click)="removing.set(printer.id)"
                      i18n="Botón@@pos.printers.remove"
                    >
                      Quitar
                    </button>
                  }
                }
              </div>
            </li>
          } @empty {
            <li i18n="Lista vacía@@pos.printers.empty">
              Esta caja no tiene impresoras configuradas.
            </li>
          }
        </ul>

        @if (!session()) {
          @if (users().length) {
            <form
              class="flex flex-col gap-3 rounded border border-border p-4"
              (submit)="unlock($event)"
            >
              <h2
                class="font-semibold"
                i18n="Título del PIN@@pos.printers.unlockTitle"
              >
                Cambiar las impresoras
              </h2>
              <label for="printer-user" i18n="Etiqueta@@pos.printers.user">
                Quién autoriza
              </label>
              <select id="printer-user" name="user" required [class]="field">
                <option value="" i18n="Opción@@pos.printers.chooseUser">
                  Elija un usuario
                </option>
                @for (user of users(); track user.id) {
                  <option [value]="user.id">{{ user.name }}</option>
                }
              </select>
              <label for="printer-pin" i18n="Etiqueta@@pos.printers.pin">
                PIN de caja
              </label>
              <input
                id="printer-pin"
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
                [class]="primary"
                [disabled]="busy()"
                i18n="Botón@@pos.printers.unlock"
              >
                Continuar
              </button>
            </form>
          } @else if (loaded()) {
            <p i18n="Sin usuarios@@pos.printers.noUsers">
              Para cambiar las impresoras se necesita un usuario con PIN. Llegan
              a la caja al sincronizar con el servidor.
            </p>
          }
        } @else if (editing(); as draft) {
          <form
            class="flex flex-col gap-3 rounded border border-border p-4"
            (submit)="save($event, draft)"
          >
            <h2 class="font-semibold">
              @if (draft.id) {
                <ng-container i18n="Título@@pos.printers.editTitle"
                  >Editar impresora</ng-container
                >
              } @else {
                <ng-container i18n="Título@@pos.printers.addTitle"
                  >Agregar impresora</ng-container
                >
              }
            </h2>
            <label for="printer-name" i18n="Etiqueta@@pos.printers.name">
              Nombre
            </label>
            <input
              id="printer-name"
              name="name"
              maxlength="60"
              autocomplete="off"
              required
              [class]="field"
              [value]="draft.name"
            />
            <label for="printer-host" i18n="Etiqueta@@pos.printers.host">
              Dirección IP
            </label>
            <input
              id="printer-host"
              name="host"
              inputmode="decimal"
              autocomplete="off"
              placeholder="192.168.1.50"
              required
              [class]="field"
              [value]="draft.host"
            />
            <label for="printer-port" i18n="Etiqueta@@pos.printers.port">
              Puerto
            </label>
            <input
              id="printer-port"
              name="port"
              inputmode="numeric"
              autocomplete="off"
              required
              [class]="field"
              [value]="draft.port"
            />
            <label for="printer-profile" i18n="Etiqueta@@pos.printers.paper">
              Tipo de papel
            </label>
            <select id="printer-profile" name="profile" [class]="field">
              @for (profile of profiles; track profile.id) {
                <option
                  [value]="profile.id"
                  [selected]="profile.id === draft.profileId"
                >
                  {{ label(profile) }}
                </option>
              }
            </select>
            <label class="flex items-center gap-2">
              <input type="checkbox" name="receipt" [checked]="draft.receipt" />
              <span i18n="Casilla@@pos.printers.receipt"
                >Usarla para los tiquetes</span
              >
            </label>
            <label class="flex items-center gap-2">
              <input
                type="checkbox"
                name="drawer"
                [checked]="draft.opensDrawer"
              />
              <span i18n="Casilla@@pos.printers.drawer"
                >Tiene el cajón de dinero conectado</span
              >
            </label>
            <div class="flex gap-2">
              <button
                type="submit"
                [class]="primary"
                [disabled]="busy()"
                i18n="Botón@@pos.printers.save"
              >
                Guardar
              </button>
              <button
                type="button"
                [class]="secondary"
                (click)="editing.set(null)"
                i18n="Botón@@pos.printers.cancel"
              >
                Cancelar
              </button>
            </div>
          </form>
        } @else {
          <div class="flex gap-2">
            <button
              type="button"
              [class]="primary"
              (click)="add()"
              i18n="Botón@@pos.printers.add"
            >
              Agregar impresora
            </button>
            <button
              type="button"
              [class]="secondary"
              (click)="finish()"
              i18n="Botón@@pos.printers.finish"
            >
              Terminar
            </button>
          </div>
        }
      }
    </main>
  `,
})
export class PrintersPage implements OnDestroy {
  private readonly hardware = inject(HARDWARE);
  private readonly admin = inject(PRINTER_ADMIN);

  protected readonly field = FIELD;
  protected readonly primary = PRIMARY;
  protected readonly secondary = SECONDARY;
  protected readonly profiles = PRINTER_PROFILES;
  protected readonly label = profileLabel;

  protected readonly available = this.hardware !== null && this.admin !== null;
  protected readonly loaded = signal(false);
  protected readonly printers = signal<readonly PrinterInfo[]>([]);
  protected readonly users = signal<readonly PrinterAdminUser[]>([]);
  protected readonly session = signal<string | null>(null);
  /** Con direcciones; vacía sin sesión. */
  private readonly settings = signal<readonly PrinterSettings[]>([]);
  protected readonly editing = signal<FormDraft | null>(null);
  protected readonly removing = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly missingReceipt = computed(
    () => this.printers().length > 0 && !this.printers().some((p) => p.receipt),
  );

  constructor() {
    void this.run(async () => {
      await this.refresh();
      const users = await this.admin?.users();
      if (users) this.users.set(this.unwrap(users) ?? []);
      this.loaded.set(true);
    });
  }

  ngOnDestroy(): void {
    this.finish();
  }

  protected addressOf(id: string): string | null {
    const connection = this.settings().find((p) => p.id === id)?.connection;
    if (connection?.kind === 'network') {
      return `${connection.host}:${connection.port}`;
    }
    return connection?.kind === 'windows-spooler'
      ? connection.printerName
      : null;
  }

  /** El formulario solo maneja impresoras de red. */
  protected editable(id: string): boolean {
    return (
      this.settings().find((p) => p.id === id)?.connection.kind === 'network'
    );
  }

  protected async unlock(event: Event): Promise<void> {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    await this.run(async () => {
      const result = await this.admin?.unlock(
        text(data, 'user'),
        text(data, 'pin'),
      );
      // El PIN no se queda escrito, acierte o no.
      (form.elements.namedItem('pin') as HTMLInputElement).value = '';
      const opened = result && this.unwrap(result);
      if (!opened) return;
      this.session.set(opened.session);
      this.settings.set(opened.printers);
    });
  }

  protected add(): void {
    this.clearMessages();
    this.editing.set({
      name: '',
      host: '',
      port: '9100',
      profileId: PRINTER_PROFILES[0].id,
      receipt: this.printers().length === 0,
      opensDrawer: false,
    });
  }

  protected edit(id: string): void {
    const printer = this.settings().find((p) => p.id === id);
    if (printer?.connection.kind !== 'network') return;
    this.clearMessages();
    this.editing.set({
      id,
      name: printer.name,
      host: printer.connection.host,
      port: String(printer.connection.port),
      profileId: printer.profileId,
      receipt: printer.receipt,
      opensDrawer: printer.opensDrawer,
    });
  }

  protected async save(event: Event, form: FormDraft): Promise<void> {
    event.preventDefault();
    const data = new FormData(event.target as HTMLFormElement);
    const draft: PrinterDraft = {
      ...(form.id === undefined ? {} : { id: form.id }),
      name: text(data, 'name'),
      profileId: text(data, 'profile'),
      connection: {
        kind: 'network',
        host: text(data, 'host'),
        port: Number(text(data, 'port')),
      },
      receipt: data.has('receipt'),
      opensDrawer: data.has('drawer'),
    };
    await this.change(
      (admin, session) => admin.save(session, draft),
      $localize`:Confirmación@@pos.printers.saved:Impresora guardada. Imprima una prueba.`,
    );
  }

  protected async remove(id: string): Promise<void> {
    this.removing.set(null);
    await this.change(
      (admin, session) => admin.remove(session, id),
      $localize`:Confirmación@@pos.printers.removed:Impresora quitada.`,
    );
  }

  protected async openDrawer(id: string): Promise<void> {
    await this.run(async () => {
      const result = await this.admin?.openDrawer(this.session() ?? '', id);
      if (result) this.unwrap(result);
    });
  }

  protected async printTest(printer: PrinterInfo): Promise<void> {
    await this.run(async () => {
      try {
        await this.hardware?.print(
          printer.id,
          renderReceipt(testReceipt(printer.name, new Date()), printer.profile),
        );
        this.notice.set(
          $localize`:Confirmación@@pos.printers.testSent:Prueba enviada. Revise el papel.`,
        );
      } catch (error) {
        this.error.set(testPrintMessage(error));
      }
    });
  }

  protected finish(): void {
    const session = this.session();
    if (session) void this.admin?.lock(session);
    this.closeSession();
    this.clearMessages();
  }

  private async change(
    run: (
      admin: NonNullable<typeof this.admin>,
      session: string,
    ) => Promise<PrinterAdminResult<readonly PrinterSettings[]>>,
    done: string,
  ): Promise<void> {
    await this.run(async () => {
      if (!this.admin) return;
      const list = this.unwrap(await run(this.admin, this.session() ?? ''));
      if (!list) return;
      this.settings.set(list);
      this.editing.set(null);
      await this.refresh();
      this.notice.set(done);
    });
  }

  private async refresh(): Promise<void> {
    if (this.hardware) this.printers.set(await this.hardware.listPrinters());
  }

  /** El valor, o `null` después de mostrar el error. */
  private unwrap<T>(result: PrinterAdminResult<T>): T | null {
    if (result.ok) return result.value;
    if (result.failure === 'SESSION_EXPIRED') this.closeSession();
    this.error.set(printerAdminMessage(result.failure, result.lockedUntil));
    return null;
  }

  private closeSession(): void {
    this.session.set(null);
    this.settings.set([]);
    this.editing.set(null);
    this.removing.set(null);
  }

  private clearMessages(): void {
    this.error.set(null);
    this.notice.set(null);
  }

  /** Una acción a la vez; un puente caído se muestra como error. */
  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy() || !this.available) return;
    this.busy.set(true);
    this.clearMessages();
    try {
      await action();
    } catch {
      this.error.set(printerAdminMessage('STORAGE'));
    } finally {
      this.busy.set(false);
    }
  }
}

interface FormDraft {
  readonly id?: string;
  readonly name: string;
  readonly host: string;
  readonly port: string;
  readonly profileId: string;
  readonly receipt: boolean;
  readonly opensDrawer: boolean;
}

const text = (data: FormData, name: string): string =>
  String(data.get(name) ?? '').trim();
