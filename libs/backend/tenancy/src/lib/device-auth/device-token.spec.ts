import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { decodeProtectedHeader, SignJWT } from 'jose';
import {
  DEVICE_TOKEN_TTL_SECONDS,
  DeviceTokenKeyError,
  DeviceTokenSigner,
  deviceTokenSignerFromEnv,
  InvalidDeviceTokenError,
} from './device-token';

const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const DEVICE = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';
const NOW = new Date('2026-12-09T15:00:00Z');

const ed25519 = (): KeyObject => generateKeyPairSync('ed25519').privateKey;
const der = (key: KeyObject): string =>
  key.export({ type: 'pkcs8', format: 'der' }).toString('base64');
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

describe('DeviceTokenSigner', () => {
  const key = ed25519();
  const signer = new DeviceTokenSigner(new Map([['k1', key]]), 'k1');

  it('firma un token de 15 minutos con tenant y dispositivo', async () => {
    const { token, expiresAt } = await signer.sign(
      { tenantId: TENANT, deviceId: DEVICE },
      NOW,
    );
    expect(expiresAt).toEqual(at(DEVICE_TOKEN_TTL_SECONDS));
    expect(DEVICE_TOKEN_TTL_SECONDS).toBe(900);
    expect(decodeProtectedHeader(token)).toEqual({
      alg: 'EdDSA',
      kid: 'k1',
      typ: 'JWT',
    });
    await expect(signer.verify(token, at(60))).resolves.toEqual({
      tenantId: TENANT,
      deviceId: DEVICE,
    });
  });

  it('rechaza el token vencido (con 30 s de tolerancia de reloj)', async () => {
    const { token } = await signer.sign(
      { tenantId: TENANT, deviceId: DEVICE },
      NOW,
    );
    await expect(signer.verify(token, at(900 + 29))).resolves.toBeDefined();
    await expect(signer.verify(token, at(900 + 31))).rejects.toBeInstanceOf(
      InvalidDeviceTokenError,
    );
  });

  it('rechaza un token alterado', async () => {
    const { token } = await signer.sign(
      { tenantId: TENANT, deviceId: DEVICE },
      NOW,
    );
    const [header, payload, signature] = token.split('.');
    const forged = JSON.parse(Buffer.from(payload, 'base64url').toString());
    forged.tenantId = '0193a5c2-0000-7000-8000-000000000000';
    const tampered = [
      header,
      Buffer.from(JSON.stringify(forged)).toString('base64url'),
      signature,
    ].join('.');
    await expect(signer.verify(tampered, at(1))).rejects.toBeInstanceOf(
      InvalidDeviceTokenError,
    );
  });

  it('rechaza un token firmado con otra llave, aunque traiga el mismo kid', async () => {
    const other = new DeviceTokenSigner(new Map([['k1', ed25519()]]), 'k1');
    const { token } = await other.sign(
      { tenantId: TENANT, deviceId: DEVICE },
      NOW,
    );
    await expect(signer.verify(token, at(1))).rejects.toThrow(
      InvalidDeviceTokenError,
    );
  });

  it('rechaza un token de usuario (sin use=device) o con otra audiencia', async () => {
    const userToken = await new SignJWT({ tenantId: TENANT, deviceId: DEVICE })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
      .setIssuer('mt-pos')
      .setAudience('mt-pos:sync')
      .setSubject(DEVICE)
      .setIssuedAt(NOW)
      .setExpirationTime(at(900))
      .sign(key);
    await expect(signer.verify(userToken, at(1))).rejects.toThrow(
      InvalidDeviceTokenError,
    );
    const otherAudience = await new SignJWT({
      tenantId: TENANT,
      deviceId: DEVICE,
      use: 'device',
    })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
      .setIssuer('mt-pos')
      .setAudience('mt-pos:admin')
      .setSubject(DEVICE)
      .setIssuedAt(NOW)
      .setExpirationTime(at(900))
      .sign(key);
    await expect(signer.verify(otherAudience, at(1))).rejects.toThrow(
      InvalidDeviceTokenError,
    );
  });

  it('rechaza "alg: none" y basura', async () => {
    const none = [
      Buffer.from('{"alg":"none","kid":"k1"}').toString('base64url'),
      Buffer.from(
        JSON.stringify({ tenantId: TENANT, deviceId: DEVICE, use: 'device' }),
      ).toString('base64url'),
      '',
    ].join('.');
    for (const token of [none, 'abc', '', 'a.b.c']) {
      await expect(signer.verify(token, at(1))).rejects.toThrow(
        InvalidDeviceTokenError,
      );
    }
  });

  it('rota llaves: la nueva firma y los tokens de la vieja siguen valiendo', async () => {
    const newKey = ed25519();
    const before = await signer.sign(
      { tenantId: TENANT, deviceId: DEVICE },
      NOW,
    );
    const rotated = new DeviceTokenSigner(
      new Map([
        ['k1', key],
        ['k2', newKey],
      ]),
      'k2',
    );
    const after = await rotated.sign(
      { tenantId: TENANT, deviceId: DEVICE },
      NOW,
    );
    expect(decodeProtectedHeader(after.token).kid).toBe('k2');
    await expect(rotated.verify(before.token, at(1))).resolves.toBeDefined();
    // Retirada la vieja, su token ya no vale.
    const retired = new DeviceTokenSigner(new Map([['k2', newKey]]), 'k2');
    await expect(retired.verify(before.token, at(1))).rejects.toThrow(
      InvalidDeviceTokenError,
    );
  });

  it('exige llaves privadas Ed25519 y una llave activa cargada', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    expect(() => new DeviceTokenSigner(new Map([['k1', rsa]]), 'k1')).toThrow(
      DeviceTokenKeyError,
    );
    expect(() => new DeviceTokenSigner(new Map([['k1', key]]), 'k9')).toThrow(
      DeviceTokenKeyError,
    );
    expect(() => new DeviceTokenSigner(new Map(), 'k1')).toThrow(
      DeviceTokenKeyError,
    );
  });
});

describe('deviceTokenSignerFromEnv', () => {
  it('lee las llaves "id:base64" y la activa', async () => {
    const k1 = ed25519();
    const k2 = ed25519();
    const signer = deviceTokenSignerFromEnv({
      DEVICE_TOKEN_KEYS: `k1:${der(k1)}, k2:${der(k2)}`,
      DEVICE_TOKEN_ACTIVE_KEY: 'k2',
    });
    const { token } = await signer.sign(
      { tenantId: TENANT, deviceId: DEVICE },
      NOW,
    );
    expect(decodeProtectedHeader(token).kid).toBe('k2');
  });

  it('falla sin variables, con formato inválido o con ids repetidos, sin mostrar la llave', () => {
    const value = der(ed25519());
    expect(() => deviceTokenSignerFromEnv({})).toThrow(DeviceTokenKeyError);
    for (const keys of [
      value,
      `k1:${value},k1:${value}`,
      'k1:bm8tZXMtdW5hLWxsYXZl',
    ]) {
      let message = '';
      try {
        deviceTokenSignerFromEnv({
          DEVICE_TOKEN_KEYS: keys,
          DEVICE_TOKEN_ACTIVE_KEY: 'k1',
        });
      } catch (error) {
        expect(error).toBeInstanceOf(DeviceTokenKeyError);
        message = (error as Error).message;
      }
      expect(message).not.toBe('');
      expect(message).not.toContain(value);
    }
  });
});
