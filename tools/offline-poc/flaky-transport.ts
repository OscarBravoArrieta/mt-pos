// Transporte de sync con red simulada. Además de «en línea» y «sin red», al
// volver la red recorre fallas reales a mitad del envío:
//   - drop:      el servidor aplica el lote completo pero la respuesta se pierde;
//   - partial:   el servidor alcanza a aplicar solo una parte del lote y se corta;
//   - duplicate: el mismo lote llega dos veces a la vez (reintento mientras el
//                primero sigue en proceso).
// Las primeras tres llamadas de cada caja fuerzan una de cada una; después,
// cada lote pierde la respuesta con probabilidad `dropRate` (RNG con semilla).
import {
  SyncTransportError,
  type SyncServerInfo,
  type SyncTransport,
} from '@mt-pos/pos-sync';
import type {
  SyncPushRequest,
  SyncPushResponse,
} from '@mt-pos/shared-contracts';

export type NetworkMode = 'online' | 'offline' | 'flaky';
type Fault = 'drop' | 'partial' | 'duplicate';

/** Generador pseudoaleatorio con semilla (mulberry32): corridas reproducibles. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class FlakyTransport implements SyncTransport {
  mode: NetworkMode = 'online';
  dropRate = 0.3;
  readonly faults = { drop: 0, partial: 0, duplicate: 0 };
  pushes = 0;
  private forced: Fault[] = ['drop', 'partial', 'duplicate'];

  constructor(
    private readonly inner: SyncTransport,
    private readonly random: () => number,
  ) {}

  async push(request: SyncPushRequest): Promise<SyncPushResponse> {
    this.pushes++;
    if (this.mode === 'offline') {
      throw new SyncTransportError('network', 'Red simulada: sin conexión');
    }
    if (this.mode === 'online') return this.inner.push(request);

    const fault: Fault | undefined =
      this.forced.shift() ??
      (this.random() < this.dropRate ? 'drop' : undefined);
    switch (fault) {
      case 'drop':
        await this.inner.push(request);
        this.faults.drop++;
        throw new SyncTransportError(
          'network',
          'Red simulada: respuesta perdida',
        );
      case 'partial': {
        // Solo llega la primera mitad del lote; la conexión se corta.
        const half = Math.max(1, Math.floor(request.events.length / 2));
        await this.inner.push({
          ...request,
          events: request.events.slice(0, half),
        });
        this.faults.partial++;
        throw new SyncTransportError('network', 'Red simulada: lote cortado');
      }
      case 'duplicate': {
        // El reintento llega mientras el primer envío sigue en el servidor.
        const [first] = await Promise.all([
          this.inner.push(request),
          this.inner.push(request),
        ]);
        this.faults.duplicate++;
        return first;
      }
      default:
        return this.inner.push(request);
    }
  }

  async serverInfo(): Promise<SyncServerInfo> {
    if (this.mode === 'offline') {
      throw new SyncTransportError('network', 'Red simulada: sin conexión');
    }
    return this.inner.serverInfo();
  }
}
