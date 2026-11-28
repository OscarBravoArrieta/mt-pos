import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';

/** Forma del logotipo según el manual de identidad. */
export type BrandLogoForm = 'principal' | 'isotipo';
/** Variación cromática del logotipo según el manual de identidad. */
export type BrandLogoTone = 'color' | 'blanco' | 'negro' | 'gris';

/** Ancho mínimo en pantalla que exige el manual para cada forma. */
export const BRAND_LOGO_MIN_WIDTH_PX: Record<BrandLogoForm, number> = {
  principal: 130,
  isotipo: 100,
};

/**
 * Logotipo de Marjo Technology.
 *
 * Los SVG viven en `libs/shared/ui/src/assets/brand` y cada app los publica
 * en `/brand` (ver `assets` en su project.json).
 *
 * - `principal`: siglas MT con el nombre; uso general.
 * - `isotipo`: solo las siglas; para tamaños pequeños, web y apps móviles.
 */
@Component({
  selector: 'ui-brand-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<img
    [src]="src()"
    [alt]="alt()"
    [style.min-width.px]="minWidth()"
  />`,
  styles: `
    :host {
      display: inline-block;
    }
    img {
      display: block;
      width: 100%;
      height: auto;
    }
  `,
})
export class BrandLogo {
  readonly form = input<BrandLogoForm>('principal');
  readonly tone = input<BrandLogoTone>('color');
  /** Nombre propio de la marca: no se traduce. */
  readonly alt = input('Marjo Technology S.A.S.');

  protected readonly src = computed(() => {
    const file = this.form() === 'principal' ? 'logo-principal' : 'isotipo';
    return `brand/${file}-${this.tone()}.svg`;
  });
  protected readonly minWidth = computed(
    () => BRAND_LOGO_MIN_WIDTH_PX[this.form()],
  );
}
