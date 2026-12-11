/**
 * Llave de cifrado de la base local (regla 13: nunca en texto plano).
 *
 * Se genera una sola vez al azar (32 bytes) y se guarda cifrada con
 * `safeStorage` de Electron, que usa el almacén del sistema operativo
 * (DPAPI en Windows, Keychain en macOS, libsecret en Linux). Solo el mismo
 * usuario del sistema en el mismo equipo puede descifrarla.
 *
 * Si la llave se pierde (archivo borrado, perfil de Windows reconstruido), la
 * base NO se puede abrir y NO se genera otra llave: se sigue el procedimiento
 * de docs/pruebas-de-concepto/offline.md §6 (conservar la base, re-enrolar la
 * caja y revisión fiscal de lo que no se sincronizó).
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';

/** Lo que se usa de `safeStorage` de Electron (inyectado para poder probar). */
export interface SecretStorage {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plain: string): Promise<Buffer>;
  decryptStringAsync(
    encrypted: Buffer,
  ): Promise<{ shouldReEncrypt: boolean; result: string }>;
  /** Solo en Linux: `basic_text` guarda en claro en la práctica. */
  getSelectedStorageBackend?(): string;
}

/** Hay base local pero no su llave: no se puede abrir y no se crea otra. */
export class DatabaseKeyMissingError extends Error {
  override readonly name = 'DatabaseKeyMissingError';
}

/** El archivo de la llave existe pero el sistema operativo no lo descifra. */
export class DatabaseKeyUnreadableError extends Error {
  override readonly name = 'DatabaseKeyUnreadableError';
}

/** Escritura atómica: temporal + fsync + rename. Un corte de luz no la trunca. */
export function writeFileAtomic(file: string, data: Buffer): void {
  const tmp = `${file}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

export async function getOrCreateDatabaseKey(options: {
  readonly keyFile: string;
  /** Archivo de la base: si existe y falta la llave, no se genera otra. */
  readonly databaseFile: string;
  readonly storage: SecretStorage;
}): Promise<string> {
  const { keyFile, databaseFile, storage } = options;
  if (!(await storage.isAsyncEncryptionAvailable())) {
    throw new Error(
      'El sistema operativo no ofrece almacenamiento cifrado para la llave',
    );
  }
  if (storage.getSelectedStorageBackend?.() === 'basic_text') {
    throw new Error(
      'El almacén de llaves del sistema guarda en texto plano (basic_text)',
    );
  }

  if (existsSync(keyFile)) {
    let decrypted: { shouldReEncrypt: boolean; result: string };
    try {
      decrypted = await storage.decryptStringAsync(readFileSync(keyFile));
    } catch {
      throw new DatabaseKeyUnreadableError(
        'El sistema operativo no pudo descifrar la llave de la base local',
      );
    }
    if (decrypted.shouldReEncrypt) {
      // El sistema rotó su llave: se guarda de nuevo, sin perder la anterior
      // hasta comprobar que la nueva descifra.
      const reencrypted = await storage.encryptStringAsync(decrypted.result);
      const check = await storage.decryptStringAsync(reencrypted);
      if (check.result === decrypted.result) {
        writeFileAtomic(keyFile, reencrypted);
      }
    }
    return decrypted.result;
  }

  if (existsSync(databaseFile)) {
    throw new DatabaseKeyMissingError(
      'Existe la base local pero falta su llave: no se genera otra',
    );
  }
  const keyHex = randomBytes(32).toString('hex');
  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileAtomic(keyFile, await storage.encryptStringAsync(keyHex));
  return keyHex;
}
