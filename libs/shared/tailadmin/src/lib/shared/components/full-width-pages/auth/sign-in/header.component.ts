import { Component, Input } from '@angular/core';

@Component({
  selector: 'ta-sign-in-header',
  templateUrl: './header.component.html',
  host: {
    class: 'contents',
  },
  styles: [
    `
      :host {
        display: contents;
      }
    `,
  ],
})
export class SignInHeaderComponent {
  @Input() title =
    $localize`:Título de la pantalla de ingreso@@ta.signIn.title:Ingresar`;
  @Input() description =
    $localize`:Instrucción de la pantalla de ingreso@@ta.signIn.description:Escriba su correo y su contraseña para ingresar.`;
  @Input() className = '';
}
