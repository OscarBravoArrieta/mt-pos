# app-pos-mobile

Envoltorio Capacitor (Android) de `app-pos`. No contiene código Angular: empaqueta la salida de `nx build app-pos`.

- Sincronizar web y plugins con el proyecto Android: `npx nx run app-pos-mobile:cap-sync`
- Abrir en Android Studio: `npx nx run app-pos-mobile:cap-open`

Los adaptadores de hardware de Android (red, Bluetooth, impresora integrada) se implementan detrás de `HardwarePort` en `libs/pos/hardware`.
