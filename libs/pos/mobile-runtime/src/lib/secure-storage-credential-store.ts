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
 */
import type { DeviceCredential, DeviceCredentialStore } from '@mt-pos/pos-sync';

/** Lo que el almacén usa de `SecureStoragePlugin`. */
export interface SecureStorage {
  get(options: { key: string }): Promise<{ value: string }>;
  set(options: { key: string; value: string }): Promise<unknown>;
  remove(options: { key: string }): Promise<unknown>;
  keys(): Promise<{ value: string[] }>;
  getPlatform(): Promise<{ value: string }>;
}

export const DEVICE_CREDENTIAL_KEY = 'mtpos.device-credential';

export class DeviceCredentialUnreadableError extends Error {
  override readonly name = 'DeviceCredentialUnreadableError';
}

export class SecureStorageDeviceCredentialStore
  implements DeviceCredentialStore
{
  constructor(private readonly storage: SecureStorage) {}

  async load(): Promise<DeviceCredential | null> {
    const { value: keys } = await this.storage.keys();
    if (!keys.includes(DEVICE_CREDENTIAL_KEY)) return null;
    let parsed: Partial<DeviceCredential>;
    try {
      const { value } = await this.storage.get({ key: DEVICE_CREDENTIAL_KEY });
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

  async save(credential: DeviceCredential): Promise<void> {
    const { value: platform } = await this.storage.getPlatform();
    if (platform !== 'android') {
      throw new Error(
        `Sin almacén cifrado del sistema para la credencial (${platform})`,
      );
    }
    await this.storage.set({
      key: DEVICE_CREDENTIAL_KEY,
      value: JSON.stringify({
        deviceId: credential.deviceId,
        tenantId: credential.tenantId,
        deviceSecret: credential.deviceSecret,
      }),
    });
  }

  async clear(): Promise<void> {
    const { value: keys } = await this.storage.keys();
    if (keys.includes(DEVICE_CREDENTIAL_KEY)) {
      await this.storage.remove({ key: DEVICE_CREDENTIAL_KEY });
    }
  }
}
