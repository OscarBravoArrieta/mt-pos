/**
 * Credencial de la caja (deviceId, tenantId y secreto) guardada con
 * `safeStorage` de Electron: DPAPI en Windows, Keychain en macOS, libsecret en
 * Linux (regla 13). Solo el mismo usuario del sistema en el mismo equipo
 * puede descifrarla. Implementa `DeviceCredentialStore` de `libs/pos/sync`.
 *
 * Si se pierde solo este archivo y la base local sigue intacta, la caja sigue
 * vendiendo offline y sus eventos quedan en el outbox: se emite otro código
 * con `pair-device --replace` para la misma terminal. Si se perdió también la
 * base (p. ej. perfil de Windows reconstruido: su llave vive en el mismo
 * almacén), la caja se enrola como terminal NUEVA (docs/arquitectura.md §2),
 * nunca con `--replace`: reiniciaría `local_seq` y los consecutivos.
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DeviceCredential, DeviceCredentialStore } from '@mt-pos/pos-sync';
import { type SecretStorage, writeFileAtomic } from '../local-db/database-key';

/** El archivo existe pero el sistema operativo no lo descifra. */
export class DeviceCredentialUnreadableError extends Error {
  override readonly name = 'DeviceCredentialUnreadableError';
}

export class SafeStorageDeviceCredentialStore implements DeviceCredentialStore {
  constructor(
    private readonly file: string,
    private readonly storage: SecretStorage,
  ) {}

  async load(): Promise<DeviceCredential | null> {
    if (!existsSync(this.file)) return null;
    let plain: string;
    try {
      const decrypted = await this.storage.decryptStringAsync(
        readFileSync(this.file),
      );
      plain = decrypted.result;
      if (decrypted.shouldReEncrypt) {
        // El sistema rotó su llave: se guarda de nuevo con la actual.
        await this.write(plain);
      }
    } catch {
      // Sin detalles: el mensaje del sistema podría incluir el contenido.
      throw new DeviceCredentialUnreadableError(
        'El sistema operativo no pudo descifrar la credencial de la caja',
      );
    }
    const parsed = JSON.parse(plain) as Partial<DeviceCredential>;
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
    await this.assertSecureBackend();
    await this.write(
      JSON.stringify({
        deviceId: credential.deviceId,
        tenantId: credential.tenantId,
        deviceSecret: credential.deviceSecret,
      }),
    );
  }

  async clear(): Promise<void> {
    rmSync(this.file, { force: true });
  }

  private async write(plain: string): Promise<void> {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileAtomic(this.file, await this.storage.encryptStringAsync(plain));
  }

  /** Mismas exigencias que la llave de la base local (database-key.ts). */
  private async assertSecureBackend(): Promise<void> {
    if (!(await this.storage.isAsyncEncryptionAvailable())) {
      throw new Error(
        'El sistema operativo no ofrece almacenamiento cifrado para la credencial',
      );
    }
    if (this.storage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error(
        'El almacén de llaves del sistema guarda en texto plano (basic_text)',
      );
    }
  }
}
