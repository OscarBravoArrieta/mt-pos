/**
 * Credencial de la caja Android (deviceId, tenantId y secreto) guardada con
 * `capacitor-secure-storage-plugin`: cifrada con una llave del Android
 * Keystore, que no sale del teléfono (regla 13). Implementa
 * `DeviceCredentialStore` de `libs/pos/sync`.
 *
 * En el navegador el plugin guarda en `localStorage` sin cifrar: la caja se
 * niega a guardar ahí (como `basic_text` en escritorio).
 *
 * Si se pierde la credencial y la base sigue intacta, la caja sigue vendiendo
 * offline; se emite otro código con `pair-device --replace` para la misma
 * terminal. Sin la base, se enrola como terminal nueva (docs/arquitectura.md §2).
 *
 * Una credencial que el servidor rechaza no se borra: pasa a la clave
 * `DEVICE_CREDENTIAL_REJECTED_KEY`, con el mismo cifrado, por si el rechazo
 * vino de un backend mal configurado (docs/arquitectura.md §5). Cada
 * operación son varias llamadas al plugin: van de a una (`serial`) para que
 * emparejar y el ciclo de sync no se mezclen.
 */
import {
  createSerialQueue,
  type DeviceCredential,
  type DeviceCredentialStore,
} from '@mt-pos/pos-sync';

/** Lo que el almacén usa de `SecureStoragePlugin`. */
export interface SecureStorage {
  get(options: { key: string }): Promise<{ value: string }>;
  set(options: { key: string; value: string }): Promise<unknown>;
  remove(options: { key: string }): Promise<unknown>;
  keys(): Promise<{ value: string[] }>;
  getPlatform(): Promise<{ value: string }>;
}

export const DEVICE_CREDENTIAL_KEY = 'mtpos.device-credential';
export const DEVICE_CREDENTIAL_REJECTED_KEY =
  'mtpos.device-credential.rejected';

export class DeviceCredentialUnreadableError extends Error {
  override readonly name = 'DeviceCredentialUnreadableError';
}

export class SecureStorageDeviceCredentialStore implements DeviceCredentialStore {
  private readonly serial = createSerialQueue();

  constructor(private readonly storage: SecureStorage) {}

  load(): Promise<DeviceCredential | null> {
    return this.serial(() => this.read(DEVICE_CREDENTIAL_KEY));
  }

  save(credential: DeviceCredential): Promise<void> {
    return this.serial(async () => {
      const { value: platform } = await this.storage.getPlatform();
      if (platform !== 'android') {
        throw new Error(
          `Sin almacén cifrado del sistema para la credencial (${platform})`,
        );
      }
      // Primero la nueva y luego se descarta la rechazada: un corte en medio
      // deja las dos, y la activa manda. Descartarla es de mejor esfuerzo: la
      // nueva ya quedó y el código ya se gastó en el servidor; un fallo aquí
      // no debe dar el emparejamiento por fallido. Una rechazada que sobra no
      // estorba: no se restaura con una activa y el próximo `reject` la
      // reemplaza.
      await this.storage.set({
        key: DEVICE_CREDENTIAL_KEY,
        value: JSON.stringify({
          deviceId: credential.deviceId,
          tenantId: credential.tenantId,
          deviceSecret: credential.deviceSecret,
        }),
      });
      await this.remove(DEVICE_CREDENTIAL_REJECTED_KEY).catch(
        (): void => undefined,
      );
    });
  }

  reject(expectedSecret: string): Promise<void> {
    return this.serial(async () => {
      const current = await this.read(DEVICE_CREDENTIAL_KEY).catch(() => null);
      if (current?.deviceSecret !== expectedSecret) return;
      await this.move(DEVICE_CREDENTIAL_KEY, DEVICE_CREDENTIAL_REJECTED_KEY);
    });
  }

  loadRejected(): Promise<DeviceCredential | null> {
    // Un respaldo ilegible no sirve; no detiene el sync.
    return this.serial(() =>
      this.read(DEVICE_CREDENTIAL_REJECTED_KEY).catch(() => null),
    );
  }

  restoreRejected(expectedSecret: string): Promise<boolean> {
    return this.serial(async () => {
      const { value: keys } = await this.storage.keys();
      if (keys.includes(DEVICE_CREDENTIAL_KEY)) return false;
      const rejected = await this.read(DEVICE_CREDENTIAL_REJECTED_KEY).catch(
        () => null,
      );
      if (rejected?.deviceSecret !== expectedSecret) return false;
      await this.move(DEVICE_CREDENTIAL_REJECTED_KEY, DEVICE_CREDENTIAL_KEY);
      return true;
    });
  }

  /**
   * Copia y luego borra el origen. Si se interrumpe en medio, quedan las dos
   * copias de la misma credencial: la activa manda.
   */
  private async move(from: string, to: string): Promise<void> {
    const { value: keys } = await this.storage.keys();
    if (!keys.includes(from)) return;
    const { value } = await this.storage.get({ key: from });
    await this.storage.set({ key: to, value });
    await this.storage.remove({ key: from });
  }

  private async remove(key: string): Promise<void> {
    const { value: keys } = await this.storage.keys();
    if (keys.includes(key)) await this.storage.remove({ key });
  }

  private async read(key: string): Promise<DeviceCredential | null> {
    const { value: keys } = await this.storage.keys();
    if (!keys.includes(key)) return null;
    let parsed: Partial<DeviceCredential>;
    try {
      const { value } = await this.storage.get({ key });
      parsed = JSON.parse(value) as Partial<DeviceCredential>;
    } catch {
      // Sin detalles: el mensaje del sistema podría incluir el contenido.
      throw new DeviceCredentialUnreadableError(
        'El almacén del sistema no pudo leer la credencial de la caja',
      );
    }
    if (
      typeof parsed.deviceId !== 'string' ||
      typeof parsed.tenantId !== 'string' ||
      typeof parsed.deviceSecret !== 'string'
    ) {
      throw new DeviceCredentialUnreadableError(
        'La credencial guardada de la caja está incompleta',
      );
    }
    return {
      deviceId: parsed.deviceId,
      tenantId: parsed.tenantId,
      deviceSecret: parsed.deviceSecret,
    };
  }
}
