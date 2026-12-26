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
 *
 * Una credencial que el servidor rechaza no se borra: pasa a
 * `<archivo>.rejected`, con el mismo cifrado, por si el rechazo vino de un
 * backend mal configurado (docs/arquitectura.md §5). Los dos cambios de
 * espacio son un `rename`, que en el mismo disco no deja el archivo a medias.
 * Las operaciones van de a una (`serial`): emparejar y el ciclo de sync no se
 * mezclan.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname } from 'node:path';
import {
  createSerialQueue,
  type DeviceCredential,
  type DeviceCredentialStore,
} from '@mt-pos/pos-sync';
import { type SecretStorage, writeFileAtomic } from '../local-db/database-key';

/** El archivo existe pero el sistema operativo no lo descifra. */
export class DeviceCredentialUnreadableError extends Error {
  override readonly name = 'DeviceCredentialUnreadableError';
}

export class SafeStorageDeviceCredentialStore implements DeviceCredentialStore {
  private readonly rejectedFile: string;
  private readonly serial = createSerialQueue();

  constructor(
    private readonly file: string,
    private readonly storage: SecretStorage,
  ) {
    this.rejectedFile = `${file}.rejected`;
  }

  load(): Promise<DeviceCredential | null> {
    return this.serial(() => this.read(this.file));
  }

  save(credential: DeviceCredential): Promise<void> {
    return this.serial(async () => {
      await this.assertSecureBackend();
      // Primero la nueva y luego se descarta la rechazada: un corte en medio
      // deja las dos, y la activa manda.
      await this.write(
        this.file,
        JSON.stringify({
          deviceId: credential.deviceId,
          tenantId: credential.tenantId,
          deviceSecret: credential.deviceSecret,
        }),
      );
      rmSync(this.rejectedFile, { force: true });
    });
  }

  reject(expectedSecret: string): Promise<void> {
    return this.serial(async () => {
      const current = await this.read(this.file).catch(() => null);
      if (current?.deviceSecret !== expectedSecret) return;
      renameSync(this.file, this.rejectedFile);
    });
  }

  loadRejected(): Promise<DeviceCredential | null> {
    // Un respaldo ilegible no sirve; no detiene el sync.
    return this.serial(() => this.read(this.rejectedFile).catch(() => null));
  }

  restoreRejected(expectedSecret: string): Promise<boolean> {
    return this.serial(async () => {
      if (existsSync(this.file)) return false;
      const rejected = await this.read(this.rejectedFile).catch(() => null);
      if (rejected?.deviceSecret !== expectedSecret) return false;
      renameSync(this.rejectedFile, this.file);
      return true;
    });
  }

  private async read(file: string): Promise<DeviceCredential | null> {
    if (!existsSync(file)) return null;
    let plain: string;
    try {
      const decrypted = await this.storage.decryptStringAsync(
        readFileSync(file),
      );
      plain = decrypted.result;
      if (decrypted.shouldReEncrypt) {
        // El sistema rotó su llave: se guarda de nuevo con la actual.
        await this.write(file, plain);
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

  private async write(file: string, plain: string): Promise<void> {
    mkdirSync(dirname(file), { recursive: true });
    writeFileAtomic(file, await this.storage.encryptStringAsync(plain));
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
