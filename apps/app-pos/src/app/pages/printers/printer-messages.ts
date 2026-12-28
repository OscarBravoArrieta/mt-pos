import {
  PrinterError,
  type PrinterAdminFailure,
  type PrinterProfile,
  type ReceiptDocument,
} from '@mt-pos/pos-hardware';

/** Mensaje cuando no se pudo entrar o guardar un cambio. */
export function printerAdminMessage(
  failure: PrinterAdminFailure,
  lockedUntil?: string,
): string {
  switch (failure) {
    case 'WRONG_PIN':
      return $localize`:Error de impresoras@@pos.printers.wrongPin:El PIN no es correcto.`;
    case 'LOCKED': {
      const time = lockedUntil
        ? new Date(lockedUntil).toLocaleTimeString('es-CO', {
            hour: 'numeric',
            minute: '2-digit',
          })
        : '';
      return $localize`:Error de impresoras@@pos.printers.locked:Usuario bloqueado por intentos fallidos. Intente después de las ${time}:time:.`;
    }
    case 'NOT_ALLOWED':
      return $localize`:Error de impresoras@@pos.printers.notAllowed:Este usuario no puede cambiar las impresoras. Pídaselo a un supervisor o al administrador.`;
    case 'UNKNOWN_USER':
    case 'NO_PIN':
      return $localize`:Error de impresoras@@pos.printers.unknownUser:Elija un usuario que tenga PIN en esta caja.`;
    case 'SESSION_EXPIRED':
      return $localize`:Error de impresoras@@pos.printers.expired:Pasó mucho tiempo sin cambios. Ingrese el PIN otra vez.`;
    case 'INVALID_NAME':
      return $localize`:Error de impresoras@@pos.printers.invalidName:Escriba un nombre de hasta 60 letras.`;
    case 'INVALID_PROFILE':
      return $localize`:Error de impresoras@@pos.printers.invalidProfile:Elija el tipo de papel.`;
    case 'INVALID_ADDRESS':
      return $localize`:Error de impresoras@@pos.printers.invalidAddress:Escriba la dirección IP de la impresora en la red del local, por ejemplo 192.168.1.50.`;
    case 'INVALID_PORT':
      return $localize`:Error de impresoras@@pos.printers.invalidPort:El puerto es un número entre 1 y 65535. Casi siempre es 9100.`;
    case 'UNKNOWN_PRINTER':
      return $localize`:Error de impresoras@@pos.printers.unknownPrinter:Esa impresora ya no está configurada.`;
    case 'PRINTER':
      return $localize`:Error de impresoras@@pos.printers.printer:La impresora no respondió. Revise que esté prendida y conectada a la red.`;
    case 'STORAGE':
      return $localize`:Error de impresoras@@pos.printers.storage:No se pudieron leer o guardar las impresoras. Llame a soporte.`;
  }
}

/** Mensaje cuando la prueba de impresión falla. */
export function testPrintMessage(error: unknown): string {
  const kind = error instanceof PrinterError ? error.kind : null;
  switch (kind) {
    case 'uncertain':
      return $localize`:Prueba de impresión@@pos.printers.testUncertain:La conexión se cortó. Mire si la prueba salió antes de repetirla.`;
    case 'unsupported':
      return $localize`:Prueba de impresión@@pos.printers.testUnsupported:Esta caja todavía no imprime por esa conexión.`;
    default:
      return printerAdminMessage('PRINTER');
  }
}

/** Nombre de un perfil para el cajero. */
export function profileLabel(
  profile: Pick<PrinterProfile, 'paperWidthMm' | 'qr'>,
): string {
  const width = profile.paperWidthMm;
  return profile.qr === 'raster'
    ? $localize`:Tipo de papel@@pos.printers.profileRaster:Papel de ${width}:width: mm, QR como imagen`
    : $localize`:Tipo de papel@@pos.printers.profile:Papel de ${width}:width: mm`;
}

/** Tiquete de prueba: tildes, ancho y QR. No es un documento de venta. */
export function testReceipt(printerName: string, now: Date): ReceiptDocument {
  return {
    header: [$localize`:Tiquete de prueba@@pos.printers.testHeader:PRUEBA`],
    title: $localize`:Tiquete de prueba@@pos.printers.testTitle:No es un documento de venta`,
    details: [
      printerName,
      now.toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }),
      $localize`:Tiquete de prueba@@pos.printers.testAccents:Tildes: á é í ó ú ñ Ñ ¿ ¡`,
    ],
    lines: [],
    totals: [],
    payments: [],
    footer: [
      $localize`:Tiquete de prueba@@pos.printers.testFooter:Si lee este texto completo y el QR, la impresora quedó bien.`,
    ],
    qr: 'MT-POS',
  };
}
