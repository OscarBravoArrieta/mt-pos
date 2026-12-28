# pos-hardware

Hardware de la caja: bytes ESC/POS, plantilla del tiquete, puertos (`HardwarePort`, `PrinterTransport`) y cola de impresión (`PrintQueue`). Es `platform:agnostic`: corre igual en Electron y en Android.

- **Tiquetes:** `renderReceipt` y luego `PrintQueuePort.enqueue`, después de confirmar la venta y en otra transacción.
- **Cajón:** `drawerPulseBytes` con `HardwarePort.print`, una sola vez. Nunca por la cola.
- Diseño: `docs/specs/hardware.md`. Prueba con impresora virtual: `tools/hardware-poc/README.md`.
- Pruebas: `npx nx test pos-hardware`.
