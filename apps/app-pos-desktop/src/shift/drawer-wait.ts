/** Lo que se espera al cajón antes de confirmar un movimiento ya guardado. */
const DRAWER_WAIT_MS = 3_000;

/**
 * Una impresora apagada tarda 10 s o más en fallar, y un cajero sin respuesta
 * registraría el movimiento otra vez (docs/specs/turnos.md §3). Al vencer la
 * espera, rechaza; el pulso ya enviado no se cancela y puede abrirlo después.
 */
export async function withDrawerWait<T>(pulse: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('El cajón no respondió a tiempo')),
      DRAWER_WAIT_MS,
    );
  });
  try {
    return await Promise.race([pulse, late]);
  } finally {
    clearTimeout(timer);
  }
}
