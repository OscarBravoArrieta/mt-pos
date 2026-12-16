import {
  DEVICE_CREDENTIAL_KEY,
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
  it('sin credencial devuelve null y clear no falla', async () => {
    const store = new SecureStorageDeviceCredentialStore(fakeStorage().storage);
    expect(await store.load()).toBeNull();
    await expect(store.clear()).resolves.toBeUndefined();
  });

  it('guarda, lee y borra solo los tres campos', async () => {
    const { storage, items } = fakeStorage();
    const store = new SecureStorageDeviceCredentialStore(storage);
    await store.save({ ...credential, extra: 'no' } as typeof credential);
    expect(JSON.parse(items.get(DEVICE_CREDENTIAL_KEY) ?? '')).toEqual(
      credential,
    );
    expect(await store.load()).toEqual(credential);
    await store.clear();
    expect(await store.load()).toBeNull();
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
