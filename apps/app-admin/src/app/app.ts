import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

/**
 * Shell raíz de app-admin. El layout (sidebar, header con el botón de tema)
 * lo pone TaLayoutComponent desde las rutas.
 */
@Component({
  imports: [RouterOutlet],
  selector: 'adm-root',
  template: '<router-outlet />',
})
export class App {}
