# app-pos-mobile

Envoltorio Capacitor (Android) de `app-pos`. No contiene código Angular: empaqueta la salida de `nx build app-pos -c mobile` (o `mobile-development`). El arranque de la caja (base local cifrada, credencial en el Keystore y sync) está en `libs/pos/mobile-runtime`.

## Requisitos

- JDK 21 (`JAVA_HOME`) y el SDK de Android, con `ANDROID_HOME` apuntando a él (en Windows suele ser `%LOCALAPPDATA%\Android\Sdk`; sin la variable, Gradle no lo encuentra salvo que `android/local.properties` tenga `sdk.dir`): `platform-tools`, `platforms;android-37.0` y `build-tools;37.0.0`. Para el emulador, además `emulator` y `system-images;android-37.0;google_apis;x86_64`.
- Gradle 9.8.2 (wrapper) y Android Gradle Plugin 9.4.1. `minSdk` 26, `compileSdk` y `targetSdk` 37.

## Comandos

- Compilar la web y sincronizar con Android: `npx nx run app-pos-mobile:cap-sync` (producción) o `npx nx run app-pos-mobile:cap-sync:development`.
- APK de depuración (build `mobile-development`): `npx nx run app-pos-mobile:apk`. Queda en `android/app/build/outputs/apk/debug/app-debug.apk`.
- Abrir en Android Studio: `npx nx run app-pos-mobile:cap-open`.
- Prueba de punta a punta en el emulador: `tools/offline-poc/android-sync.ts` (ver `tools/offline-poc/README.md`).

## Builds

| Build                | Servidor                            | HTTP sin cifrar      | Ganchos de prueba |
| -------------------- | ----------------------------------- | -------------------- | ----------------- |
| `mobile-development` | `http://localhost:3000/api/graphql` | Solo hacia el equipo | Sí                |
| `mobile`             | Pendiente (sin servidor)            | No                   | No                |

- El teléfono o el emulador llega al backend del equipo con `adb reverse tcp:3000 tcp:3000`. No se usa `10.0.2.2`: en los emuladores recientes la app sale por wifi, donde esa dirección es el router virtual y no el equipo.
- El permiso de HTTP sin cifrar está en `android/app/src/debug`: no entra al APK de producción.
- La app no se respalda ni se copia a otro teléfono (`allowBackup="false"` y `data_extraction_rules.xml`): la base y la credencial dependen de llaves del Keystore que no viajan, y una copia vieja repetiría consecutivos.

## Pendientes

- La URL del servidor de producción y la firma del APK de producción.
- `minifyEnabled` sigue en `false`: falta probar las reglas de R8 con los plugins.
- Los adaptadores de hardware de Android (red, Bluetooth, impresora integrada), detrás de `HardwarePort` en `libs/pos/hardware`.
- El sync corre solo con la app en primer plano.
