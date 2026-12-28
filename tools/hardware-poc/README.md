# Prueba de concepto de hardware

Arnés de la prueba de `docs/arquitectura.md` §8. Los resultados están en `docs/pruebas-de-concepto/hardware.md`.

**Fase 1 (sin equipos).** Los bytes ESC/POS se generan en `libs/pos/hardware`. El escritorio los envía por TCP 9100 a una impresora virtual que los decodifica como texto.

## Prueba de humo dentro de Electron

Recorre el camino real: una página que hace de Angular, el preload compilado, el IPC, `DesktopHardware`, el transporte TCP y la impresora virtual.

```bash
npx nx build app-pos-desktop
npx esbuild tools/hardware-poc/electron-smoke.ts --bundle --platform=node \
  --format=cjs --external:electron --external:better-sqlite3-multiple-ciphers \
  --tsconfig=tsconfig.base.json \
  --outfile=tmp/hardware-poc/electron-smoke.cjs
npx electron tmp/hardware-poc/electron-smoke.cjs
```

Termina con `PRUEBA SUPERADA` (código 0) o `PRUEBA FALLIDA` (código 1). No necesita red: las impresoras virtuales escuchan en `127.0.0.1`. La verificación de tiempo agotado usa `192.0.2.1`, una dirección de documentación que nunca responde.

## Impresora virtual

```bash
npx tsx --tsconfig tsconfig.base.json tools/hardware-poc/virtual-printer.ts [puerto=9100] [columnas=48]
```

Escucha como una impresora de red y muestra cada tiquete como texto, con el contenido del QR nativo, el tamaño de las imágenes (QR ráster), los cortes, los pulsos de cajón y los bytes que no reconoce.

## Imprimir el tiquete de ejemplo

```bash
npx tsx --tsconfig tsconfig.base.json tools/hardware-poc/print-sample.ts <host> [puerto=9100] [perfil] [--cajon]
```

Perfiles: `generic-80mm` (por defecto), `generic-58mm`, `generic-80mm-raster-qr` y `generic-58mm-raster-qr`; los dos últimos imprimen el QR como imagen, para impresoras sin QR nativo. Funciona igual con una impresora de red real y con la impresora virtual. `--cajon` abre además el cajón.

## Configuración de impresoras en el escritorio

Se configuran en la pantalla «Impresoras» de la caja, con el PIN de un supervisor o administrador (`docs/specs/hardware.md` §5).

Una caja que nunca ha tenido impresoras importa una sola vez el `printers.json` de la carpeta de datos (`app.getPath('userData')`), si existe:

```json
[
  {
    "id": "caja",
    "name": "Impresora caja",
    "profile": "generic-80mm",
    "connection": { "kind": "network", "host": "192.168.1.50", "port": 9100 }
  }
]
```

## Verificar tipos

`npx nx typecheck tools-hardware-poc` (también lo corre el CI).
