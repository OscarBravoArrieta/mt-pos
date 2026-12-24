import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CredentialBusyError, readCredential } from '@mt-pos/pos-sync';
import type { SecretStorage } from '../local-db/database-key';
import {
  DeviceCredentialUnreadableError,
  SafeStorageDeviceCredentialStore,
} from './device-credential-store';

/** Cifrado de juguete: invierte los bytes y antepone una marca. */
function fakeStorage(): SecretStorage {
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (plain) =>
      Buffer.concat([Buffer.from('ENC:'), Buffer.from(plain).reverse()]),
    decryptStringAsync: async (encrypted) => {
      if (!encrypted.subarray(0, 4).equals(Buffer.from('ENC:'))) {
        throw new Error('no descifra');
      }
      return {
        shouldReEncrypt: false,
        result: Buffer.from(encrypted.subarray(4)).reverse().toString(),
      };
    },
  };
}

const credential = {
  deviceId: '0193e1a0-0000-7000-8000-000000000001',
  tenantId: '0193e1a0-0000-7000-8000-000000000002',
  deviceSecret: 'secreto-de-prueba',
};

describe('SafeStorageDeviceCredentialStore', () => {
  let dir: string;
  let file: string;
  let store: SafeStorageDeviceCredentialStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mt-pos-cred-'));
    file = join(dir, 'device.cred');
    store = new SafeStorageDeviceCredentialStore(file, fakeStorage());
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('guarda cifrado y lee solo los tres campos', async () => {
    await store.save({ ...credential, extra: 'no' } as typeof credential);
    expect(readFileSync(file).toString('latin1')).not.toContain('deviceSecret');
    expect(await store.load()).toEqual(credential);
  });

  it('rechazada: sale del espacio activo, queda cifrada aparte y se puede restaurar', async () => {
    await store.save(credential);
    await store.reject(credential.deviceSecret);
    expect(await store.load()).toBeNull();
    expect(existsSync(`${file}.rejected`)).toBe(true);
    expect(readFileSync(`${file}.rejected`).toString('latin1')).not.toContain(
      'secreto',
    );
    expect(await store.loadRejected()).toEqual(credential);

    expect(await store.restoreRejected(credential.deviceSecret)).toBe(true);
    expect(await store.load()).toEqual(credential);
    expect(await store.loadRejected()).toBeNull();
  });

  it('emparejar no falla si no puede borrar la rechazada: la nueva ya quedó y manda', async () => {
    // Un directorio en lugar del archivo: `rmSync` sin `recursive` lanza,
    // como con un archivo bloqueado.
    mkdirSync(`${file}.rejected`);
    writeFileSync(join(`${file}.rejected`, 'x'), 'x');
    await expect(store.save(credential)).resolves.toBeUndefined();
    expect(await store.load()).toEqual(credential);
    expect(await store.restoreRejected(credential.deviceSecret)).toBe(false);
  });

  it('solo aparta la activa si su secreto es el rechazado', async () => {
    const fresh = { ...credential, deviceSecret: 'nuevo' };
    await store.save(fresh);
    await store.reject(credential.deviceSecret);
    expect(await store.load()).toEqual(fresh);
    expect(await store.loadRejected()).toBeNull();
  });

  it('emparejar de nuevo descarta la rechazada; restaurar ya no pisa la nueva', async () => {
    await store.save(credential);
    await store.reject(credential.deviceSecret);
    const fresh = { ...credential, deviceSecret: 'nuevo' };
    await store.save(fresh);
    expect(await store.loadRejected()).toBeNull();
    expect(await store.restoreRejected(credential.deviceSecret)).toBe(false);
    expect(await store.load()).toEqual(fresh);
  });

  it('no restaura si ya hay activa, ni una rechazada con otro secreto', async () => {
    await store.save(credential);
    await store.reject(credential.deviceSecret);
    expect(await store.restoreRejected('otro')).toBe(false);
    await store.save({ ...credential, deviceSecret: 'nuevo' });
    expect(await store.restoreRejected(credential.deviceSecret)).toBe(false);
  });

  it('emparejar a la vez que se restaura: gana la nueva', async () => {
    await store.save(credential);
    await store.reject(credential.deviceSecret);
    const fresh = { ...credential, deviceSecret: 'nuevo' };
    const [, restored] = await Promise.all([
      store.save(fresh),
      store.restoreRejected(credential.deviceSecret),
    ]);
    expect(restored).toBe(false);
    expect(await store.load()).toEqual(fresh);
    expect(await store.loadRejected()).toBeNull();
  });

  it('emparejar a la vez que se aparta la vieja: la nueva no se pierde', async () => {
    await store.save(credential);
    const fresh = { ...credential, deviceSecret: 'nuevo' };
    await Promise.all([
      store.save(fresh),
      store.reject(credential.deviceSecret),
    ]);
    expect(await store.load()).toEqual(fresh);
  });

  it('una segunda rechazada reemplaza a la anterior', async () => {
    await store.save(credential);
    await store.reject(credential.deviceSecret);
    const second = { ...credential, deviceSecret: 'segundo' };
    await store.save(second);
    await store.reject(second.deviceSecret);
    expect(await store.loadRejected()).toEqual(second);
  });

  it('sin nada que mover, reject y restoreRejected no fallan', async () => {
    await expect(store.reject('x')).resolves.toBeUndefined();
    await expect(store.restoreRejected('x')).resolves.toBe(false);
    expect(await store.loadRejected()).toBeNull();
  });

  it('una rechazada ilegible se toma como ausente; la activa ilegible sí falla', async () => {
    writeFileSync(`${file}.rejected`, 'basura');
    expect(await store.loadRejected()).toBeNull();
    writeFileSync(file, 'basura');
    await expect(store.load()).rejects.toBeInstanceOf(
      DeviceCredentialUnreadableError,
    );
    // No se arregla esperando: la caja pide soporte de inmediato.
    expect(await readCredential(store)).toEqual({
      status: 'unreadable',
      transient: false,
    });
  });

  it('un JSON dañado tras descifrar también es ilegible', async () => {
    writeFileSync(
      file,
      Buffer.concat([Buffer.from('ENC:'), Buffer.from('{roto').reverse()]),
    );
    await expect(store.load()).rejects.toBeInstanceOf(
      DeviceCredentialUnreadableError,
    );
  });

  it('si el sistema rotó la llave y no se puede reescribir, la lee igual y reintenta después', async () => {
    await store.save(credential);
    let writes = 0;
    const base = fakeStorage();
    const rotating: SecretStorage = {
      ...base,
      decryptStringAsync: async (encrypted) => ({
        ...(await base.decryptStringAsync(encrypted)),
        shouldReEncrypt: true,
      }),
      encryptStringAsync: async (plain) => {
        writes++;
        if (writes === 1) throw new Error('disco lleno');
        return base.encryptStringAsync(plain);
      },
    };
    const rotated = new SafeStorageDeviceCredentialStore(file, rotating);
    // La reescritura falla: no es ilegible.
    await expect(rotated.load()).resolves.toEqual(credential);
    // La siguiente lectura la reescribe.
    await expect(rotated.load()).resolves.toEqual(credential);
    expect(writes).toBe(2);
  });

  it('archivo bloqueado (EBUSY): es pasajero y no se aparta', async () => {
    await store.save(credential);
    let locked = true;
    const busy = new SafeStorageDeviceCredentialStore(
      file,
      fakeStorage(),
      (path) => {
        if (locked && path === file) {
          throw Object.assign(new Error('resource busy'), { code: 'EBUSY' });
        }
        return readFileSync(path);
      },
    );
    await expect(busy.load()).rejects.toBeInstanceOf(CredentialBusyError);
    expect(await readCredential(busy)).toEqual({
      status: 'unreadable',
      transient: true,
    });
    // No la puede leer: no la aparta aunque el secreto sea el negado.
    await busy.reject(credential.deviceSecret);
    expect(existsSync(`${file}.rejected`)).toBe(false);
    locked = false;
    await expect(busy.load()).resolves.toEqual(credential);
  });

  it('un error de disco que no es «no existe» ni un bloqueo es ilegible, y no deja restaurar la rechazada', async () => {
    await store.save(credential);
    await store.reject(credential.deviceSecret);
    // Un directorio en lugar del archivo: leerlo falla con EISDIR, que no se
    // arregla esperando.
    mkdirSync(file);
    await expect(store.load()).rejects.toBeInstanceOf(
      DeviceCredentialUnreadableError,
    );
    expect(await readCredential(store)).toEqual({
      status: 'unreadable',
      transient: false,
    });
    await expect(store.restoreRejected(credential.deviceSecret)).resolves.toBe(
      false,
    );
    expect(existsSync(`${file}.rejected`)).toBe(true);
  });
});
