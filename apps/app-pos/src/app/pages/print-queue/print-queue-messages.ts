import type { PrintJobInfo } from '@mt-pos/pos-hardware';

/** Qué se intentó imprimir, con su número si lo tiene. */
export function printJobTitle(
  job: Pick<PrintJobInfo, 'kind' | 'label'>,
): string {
  const kind = kindName(job.kind);
  return job.label ? `${kind} ${job.label}` : kind;
}

function kindName(kind: PrintJobInfo['kind']): string {
  switch (kind) {
    case 'RECEIPT':
      return $localize`:Tipo de impresión@@pos.printQueue.receipt:Tiquete`;
    case 'KITCHEN':
      return $localize`:Tipo de impresión@@pos.printQueue.kitchen:Comanda`;
    case 'LABEL':
      return $localize`:Tipo de impresión@@pos.printQueue.label:Etiqueta`;
    case 'REPORT':
      return $localize`:Tipo de impresión@@pos.printQueue.report:Reporte`;
  }
}

/** Por qué espera al cajero un trabajo fallido y qué debe hacer. */
export function printFailureMessage(
  job: Pick<PrintJobInfo, 'errorKind'>,
  /** `null` si la impresora ya no está configurada. */
  printer: string | null,
): string {
  if (printer === null) {
    return job.errorKind === 'uncertain'
      ? $localize`:Falla de impresión@@pos.printQueue.uncertainNoPrinter:Pudo haber salido. Su impresora ya no está configurada: no se puede imprimir desde aquí.`
      : $localize`:Falla de impresión@@pos.printQueue.noPrinter:No salió: su impresora ya no está configurada. No se puede imprimir desde aquí.`;
  }
  switch (job.errorKind) {
    case 'uncertain':
      return $localize`:Falla de impresión@@pos.printQueue.uncertain:Pudo haber salido. Mire el papel antes de imprimirlo otra vez.`;
    case 'offline':
    case 'timeout':
      return $localize`:Falla de impresión@@pos.printQueue.offline:No salió: la impresora no respondió. Revise que esté prendida y conectada.`;
    case 'unsupported':
      return $localize`:Falla de impresión@@pos.printQueue.unsupported:No salió: esta caja todavía no imprime por esa conexión.`;
    default:
      return $localize`:Falla de impresión@@pos.printQueue.failed:No salió. Si se repite, llame a soporte.`;
  }
}

/** Con el día: un trabajo fallido se conserva hasta 30 días. */
export function printJobTime(createdAt: string): string {
  return new Date(createdAt).toLocaleString('es-CO', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}
