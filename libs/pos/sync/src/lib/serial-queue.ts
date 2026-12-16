/**
 * Cola que corre las tareas de a una, en orden de llegada. La usan los
 * almacenes de la credencial: `pairDevice` (desde la interfaz) y el ciclo de
 * sync pueden tocar el almacén a la vez, y cada operación del almacén son
 * varios pasos asíncronos que no deben mezclarse.
 */
export type SerialQueue = <T>(task: () => Promise<T>) => Promise<T>;

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    // Un fallo no detiene las tareas siguientes.
    tail = run.then(
      (): void => undefined,
      (): void => undefined,
    );
    return run;
  };
}
