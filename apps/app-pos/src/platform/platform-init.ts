/**
 * Arranque propio de cada envoltorio, antes de Angular. En el navegador y en
 * Electron no hace nada (el preload ya dejó el puente de sync). Los builds
 * `mobile` y `mobile-development` lo reemplazan (fileReplacements de
 * project.json) por el arranque de la caja Android.
 */
export function initPlatform(): void {
  // Nada que hacer fuera de Android.
}
