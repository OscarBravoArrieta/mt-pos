import {
  DEVICE_CREDENTIAL_KEY,
  DEVICE_CREDENTIAL_REJECTED_KEY,
  DeviceCredentialUnreadableError,
  SecureStorageDeviceCredentialStore,
  type SecureStorage,
} from './secure-storage-credential-store';

/** Como el plugin: `get` y `remove` fallan si la llave no existe. */
function fakeStorage(platform = 'android') {
  const items = new Map<string, string>();
  const storage: SecureStorage = {
    get: async ({ key }) => {
      const value = items.get(key);
      if (value === undefined)
        throw new Error('Item with given key does not exist');
      return { value };
    },
    set: async ({ key, value }) => {
      items.set(key, value);
      return { value: true };
    },
    remove: async ({ key }) => {
      if (!items.delete(key))
        throw new Error('Item with given key does not exist');
      return { value: true };
    },
    keys: async () => ({ value: [...items.keys()] }),
    getPlatform: async () => ({ value: platform }),
  };
  return { storage, items };
}

const credential = {
  deviceId: '0193e1a0-0000-7000-8000-000000000001',
  tenantId: '0193e1a0-0000-7000-8000-000000000002',
  deviceSecret: 'secreto-de-prueba',
};

describe('SecureStorageDeviceCredentialStore', () => {
  it('sin credencial devuelve null; reject y restoreRejected no fallan', async () => {
    const store = new SecureStorageDeviceCredentialStore(fakeStorage().storage);
    expect(await store.load()).toBeNull();
    await expect(store.reject('x')).resolves.toBeUndefined();
    await expect(store.restoreRejected('x')).resolves.toBe(false);
    expect(await store.loadRejected()).toBeNull();
  });

  it('guarda y lee solo los tres campos', async () => {
    const { storage, items } = fakeStorage();
    const store = new SecureStorageDeviceCredentialStore(storage);
    await store.save({ ...credential, extra: 'no' } as typeof credential);
    expect(JSON.parse(items.get(DEVICE_CREDENTIAL_KEY) ?? '')).toEqual(
      credential,
    );
    expect(await store.load()).toEqual(credential);
  });

  it('rechazada: pasa a su propia clave y se puede restaurar', async () => {
    const { storage, items } = fakeStorage();
    const store = new SecureStorageDeviceCredentialStore(storage);
    await store.save(credential);
    await store.reject('otro');
    expect(await store.load()).toEqual(credential);
    await store.reject(credential.deviceSecret);
    expect(await store.load()).toBeNull();
    expect([...items.keys()]).toEqual([DEVICE_CREDENTIAL_REJECTED_KEY]);
    expect(await store.loadRejected()).toEqual(credential);
    expect(await store.restoreRejected('otro')).toBe(false);
    expect(await store.restoreRejected(credential.deviceSecret)).toBe(true);
    expect(await store.load()).toEqual(credential);
    expect([...items.keys()]).toEqual([DEVICE_CREDENTIAL_KEY]);
  });

  it('emparejar de nuevo descarta la rechazada', async () => {
    const { storage, items } = fakeStorage();
    const store = new SecureStorageDeviceCredentialStore(storage);
    await store.save(credential);
    await store.reject(credential.deviceSecret);
    const fresh = { ...credential, deviceSecret: 'nuevo' };
    await store.save(fresh);
    expect(items.has(DEVICE_CREDENTIAL_REJECTED_KEY)).toBe(false);
    expect(await store.restoreRejected(credential.deviceSecret)).toBe(false);
    expect(await store.load()).toEqual(fresh);
  });

  it('emparejar no falla si no puede borrar la rechazada: la nueva ya quedó y manda', async () => {
    const { storage, items } = fakeStorage();
    const store = new SecureStorageDeviceCredentialStore(storage);
    await store.save(credential);
    await store.reject(credential.deviceSecret);
    const remove = storage.remove;
    storage.remove = async () => {
      throw new Error('Keystore ocupado');
    };
    const fresh = { ...credential, deviceSecret: 'nuevo' };
    await expect(store.save(fresh)).resolves.toBeUndefined();
    storage.remove = remove;
    expect(await store.load()).toEqual(fresh);
    expect(items.has(DEVICE_CREDENTIAL_REJECTED_KEY)).toBe(true);
    expect(await store.restoreRejected(credential.deviceSecret)).toBe(false);
  });

  it('emparejar a la vez que se restaura o se aparta la vieja: gana la nueva', async () => {
    const { storage } = fakeStorage();
    const store = new SecureStorageDeviceCredentialStore(storage);
    const fresh = { ...credential, deviceSecret: 'nuevo' };
    await store.save(credential);
    await store.reject(credential.deviceSecret);
    const [, restored] = await Promise.all([
      store.save(fresh),
      store.restoreRejected(credential.deviceSecret),
    ]);
    expect(restored).toBe(false);
    expect(await store.load()).toEqual(fresh);

    await store.save(credential);
    await Promise.all([
      store.save(fresh),
      store.reject(credential.deviceSecret),
    ]);
    expect(await store.load()).toEqual(fresh);
  });

  it('una rechazada ilegible se toma como ausente', async () => {
    const { storage, items } = fakeStorage();
    items.set(DEVICE_CREDENTIAL_REJECTED_KEY, '{"deviceSecret":"no-mostrar"');
    const store = new SecureStorageDeviceCredentialStore(storage);
    expect(await store.loadRejected()).toBeNull();
  });

  it('se niega a guardar fuera de Android (el navegador guarda sin cifrar)', async () => {
    const { storage, items } = fakeStorage('web');
    const store = new SecureStorageDeviceCredentialStore(storage);
    await expect(store.save(credential)).rejects.toThrow(/web/);
    expect(items.size).toBe(0);
  });

  it('una credencial dañada falla sin mostrar su contenido', async () => {
    const { storage, items } = fakeStorage();
    items.set(DEVICE_CREDENTIAL_KEY, '{"deviceSecret":"no-mostrar"');
    const store = new SecureStorageDeviceCredentialStore(storage);
    const error = await store.load().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeviceCredentialUnreadableError);
    expect(String(error)).not.toContain('no-mostrar');

    items.set(DEVICE_CREDENTIAL_KEY, JSON.stringify({ deviceId: 'x' }));
    await expect(store.load()).rejects.toThrow(/incompleta/);
  });
});
