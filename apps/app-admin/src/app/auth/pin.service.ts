import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type { PinErrorCode } from '@mt-pos/shared-contracts';
import { firstValueFrom } from 'rxjs';

const SET_MY_PIN = `mutation SetMyPin($pin: String!, $password: String!) {
  setMyPin(pin: $pin, password: $password)
}`;

interface GraphqlResponse {
  data?: { setMyPin?: boolean } | null;
  errors?: { extensions?: { code?: string } }[];
}

/** Falla de `setMyPin`; `NETWORK` si no hubo respuesta del servidor. */
export class PinFailure extends Error {
  override readonly name = 'PinFailure';
  constructor(readonly code: PinErrorCode | 'NETWORK') {
    super(code);
  }
}

const KNOWN: readonly string[] = [
  'PIN_FORMAT',
  'PIN_TRIVIAL',
  'INVALID_CREDENTIALS',
  'USER_NOT_FOUND',
  'FORBIDDEN',
  'TOO_MANY_REQUESTS',
] satisfies readonly PinErrorCode[];

/**
 * PIN de la caja de la persona de la sesión (docs/arquitectura.md §5,
 * «Usuarios con PIN en la caja»). Llega a las cajas en su próximo syncPull.
 */
@Injectable({ providedIn: 'root' })
export class PinService {
  private readonly http = inject(HttpClient);

  async setMyPin(pin: string, password: string): Promise<void> {
    let response: GraphqlResponse;
    try {
      response = await firstValueFrom(
        this.http.post<GraphqlResponse>('/api/graphql', {
          query: SET_MY_PIN,
          variables: { pin, password },
        }),
      );
    } catch {
      throw new PinFailure('NETWORK');
    }
    const code = response.errors?.[0]?.extensions?.code;
    if (code) {
      throw new PinFailure(
        KNOWN.includes(code) ? (code as PinErrorCode) : 'NETWORK',
      );
    }
    if (response.data?.setMyPin !== true) throw new PinFailure('NETWORK');
  }
}
