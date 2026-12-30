import { withDrawerWait } from './drawer-wait';

describe('withDrawerWait', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('devuelve lo que diga el cajón y no deja la espera pendiente', async () => {
    await expect(withDrawerWait(Promise.resolve('opened'))).resolves.toBe(
      'opened',
    );
    const off = new Error('impresora apagada');
    await expect(withDrawerWait(Promise.reject(off))).rejects.toBe(off);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('no espera más de 3 s, y un fallo posterior no queda suelto', async () => {
    let fail = (error: Error): void => void error;
    const outcome = vi.fn();
    void withDrawerWait(
      new Promise<never>((_, reject) => (fail = reject)),
    ).catch(outcome);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(outcome).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toHaveBeenCalledOnce();
    fail(new Error('impresora apagada'));
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toHaveBeenCalledOnce();
  });
});
