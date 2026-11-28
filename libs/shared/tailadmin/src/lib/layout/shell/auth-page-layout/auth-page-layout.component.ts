import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BrandLogo, ThemeToggle } from '@mt-pos/shared-ui';
import { GridShapeComponent } from '../../../shared/components/common/grid-shape/grid-shape.component';

/** Layout de las pantallas de autenticación (adaptado de TailAdmin). */
@Component({
  selector: 'ta-auth-page-layout',
  imports: [GridShapeComponent, RouterLink, BrandLogo, ThemeToggle],
  templateUrl: './auth-page-layout.component.html',
})
export class AuthPageLayoutComponent {}
