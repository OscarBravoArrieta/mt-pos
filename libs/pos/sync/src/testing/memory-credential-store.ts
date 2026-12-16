/**
 * `DeviceCredentialStore` en memoria para las pruebas, con sus dos espacios:
 * la credencial activa (`value`) y la rechazada (`rejectedValue`).
 */
import type {
  DeviceCredential,
  DeviceCredentialStore,
} from '../lib/device-session';

export class MemoryCredentialStore implements DeviceCredentialStore {
  constructor(
    public value: DeviceCredential | null = null,
    public rejectedValue: DeviceCredential | null = null,
  ) {}

  async load(): Promise<DeviceCredential | null> {
    return this.value;
  }

  async save(credential: DeviceCredential): Promise<void> {
    this.value = credential;
    this.rejectedValue = null;
  }

  async reject(expectedSecret: string): Promise<void> {
    if (this.value?.deviceSecret !== expectedSecret) return;
    this.rejectedValue = this.value;
    this.value = null;
  }

  async loadRejected(): Promise<DeviceCredential | null> {
    return this.rejectedValue;
  }

  async restoreRejected(expectedSecret: string): Promise<boolean> {
    if (this.value || this.rejectedValue?.deviceSecret !== expectedSecret) {
      return false;
    }
    this.value = this.rejectedValue;
    this.rejectedValue = null;
    return true;
  }
}
