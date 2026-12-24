/**
 * `DeviceCredentialStore` en memoria para las pruebas, con sus dos espacios:
 * la credencial activa (`value`) y la rechazada (`rejectedValue`).
 */
import {
  CredentialBusyError,
  type DeviceCredential,
  type DeviceCredentialStore,
} from '../lib/device-session';

export class MemoryCredentialStore implements DeviceCredentialStore {
  constructor(
    public value: DeviceCredential | null = null,
    public rejectedValue: DeviceCredential | null = null,
  ) {}

  /**
   * Simula un archivo de credencial que existe pero no se puede leer (otra
   * llave del sistema, archivo dañado): `load` lanza hasta que se guarde una.
   */
  unreadable = false;

  /**
   * Simula un archivo que existe pero no se deja leer por un momento
   * (antivirus): `load` lanza `CredentialBusyError` mientras siga en `true`.
   */
  busy = false;

  async load(): Promise<DeviceCredential | null> {
    if (this.unreadable) throw new Error('no se puede descifrar');
    if (this.busy) throw new CredentialBusyError('archivo ocupado');
    return this.value;
  }

  async save(credential: DeviceCredential): Promise<void> {
    this.value = credential;
    this.rejectedValue = null;
    this.unreadable = false;
  }

  async reject(expectedSecret: string): Promise<void> {
    // Como los reales: una activa ilegible no se aparta.
    if (this.unreadable || this.busy) return;
    if (this.value?.deviceSecret !== expectedSecret) return;
    this.rejectedValue = this.value;
    this.value = null;
  }

  async loadRejected(): Promise<DeviceCredential | null> {
    return this.rejectedValue;
  }

  async restoreRejected(expectedSecret: string): Promise<boolean> {
    // Como los reales: una activa ilegible sigue existiendo y no se pisa.
    if (
      this.unreadable ||
      this.busy ||
      this.value ||
      this.rejectedValue?.deviceSecret !== expectedSecret
    ) {
      return false;
    }
    this.value = this.rejectedValue;
    this.rejectedValue = null;
    return true;
  }
}
