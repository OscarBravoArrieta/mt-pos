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
import { mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  CredentialBusyError,
  createSerialQueue,
  type DeviceCredential,
  type DeviceCredentialStore,
} from '@mt-pos/pos-sync';
import { type SecretStorage, writeFileAtomic } from '../local-db/database-key';

/**
 * El archivo se leyó pero no se descifra o está dañado: no pasa esperando.
 * Si no se pudo leer el archivo, `CredentialBusyError` (pasajero).
 */
export class DeviceCredentialUnreadableError extends Error {
  override readonly name = 'DeviceCredentialUnreadableError';
}

export class SafeStorageDeviceCredentialStore implements DeviceCredentialStore {
  private readonly rejectedFile: string;
  private readonly serial = createSerialQueue();

  constructor(
    private readonly file: string,
    private readonly storage: SecretStorage,
    /** Solo para las pruebas: simular un archivo bloqueado (EBUSY). */
    private readonly readFile: (file: string) => Buffer = readFileSync,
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
      // deja las dos, y la activa manda. Descartarla es de mejor esfuerzo: la
      // nueva ya quedó y el código ya se gastó en el servidor; un fallo aquí
      // (archivo bloqueado) no debe dar el emparejamiento por fallido. Una
      // rechazada que sobra no estorba: no se restaura con una activa y el
      // próximo `reject` la reemplaza.
      await this.write(
        this.file,
        JSON.stringify({
          deviceId: credential.deviceId,
          tenantId: credential.tenantId,
          deviceSecret: credential.deviceSecret,
        }),
      );
      try {
        rmSync(this.rejectedFile, { force: true });
      } catch {
        // Ver arriba: la activa manda.
      }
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
      // Si no se sabe si la activa existe (permisos), no se pisa.
      if (fileExists(this.file) !== false) return false;
      const rejected = await this.read(this.rejectedFile).catch(() => null);
      if (rejected?.deviceSecret !== expectedSecret) return false;
      renameSync(this.rejectedFile, this.file);
      return true;
    });
  }

  private async read(file: string): Promise<DeviceCredential | null> {
    let bytes: Buffer;
    try {
      bytes = this.readFile(file);
    } catch (error) {
      // Solo «no existe» es «sin credencial». Otro error no lo es: la caja
      // no debe actuar como si nunca se hubiera emparejado. EBUSY, EPERM,
      // EACCES y EAGAIN (el antivirus o la copia de seguridad tienen el
      // archivo) son pasajeros: el archivo sigue ahí y no se sabe nada de su
      // contenido; si persisten, el runner termina pidiendo soporte. El resto
      // (EISDIR, EIO: disco dañado) no se arregla esperando.
      if (isMissing(error)) return null;
      if (isBusy(error)) {
        throw new CredentialBusyError(
          'El sistema operativo no dejó leer la credencial de la caja',
        );
      }
      throw new DeviceCredentialUnreadableError(
        'El sistema operativo no pudo leer la credencial de la caja',
      );
    }
    let plain: string;
    let reEncrypt: boolean;
    try {
      const decrypted = await this.storage.decryptStringAsync(bytes);
      plain = decrypted.result;
      reEncrypt = decrypted.shouldReEncrypt;
    } catch {
      // Sin detalles: el mensaje del sistema podría incluir el contenido.
      throw new DeviceCredentialUnreadableError(
        'El sistema operativo no pudo descifrar la credencial de la caja',
      );
    }
    let parsed: Partial<DeviceCredential>;
    try {
      parsed = JSON.parse(plain) as Partial<DeviceCredential>;
    } catch {
      throw new DeviceCredentialUnreadableError(
        'La credencial guardada de la caja está dañada',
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
    if (reEncrypt) {
      // El sistema rotó su llave: se guarda de nuevo con la actual. Si no se
      // puede escribir (disco lleno, solo lectura), la credencial descifrada
      // sirve igual y se reintenta en la siguiente lectura: no es ilegible.
      await this.write(file, plain).catch(() => undefined);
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

const BUSY_CODES: ReadonlySet<string> = new Set([
  'EBUSY',
  'EPERM',
  'EACCES',
  'EAGAIN',
]);

function isBusy(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code !== undefined && BUSY_CODES.has(code);
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

/** `true` o `false`; `null` si no se sabe (permisos u otro error de disco). */
function fileExists(file: string): boolean | null {
  try {
    statSync(file);
    return true;
  } catch (error) {
    return isMissing(error) ? false : null;
  }
}
