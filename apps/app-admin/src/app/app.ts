import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

/** Shell raíz de app-admin. Las pantallas llegan como rutas desde libs/. */
@Component({
  imports: [RouterOutlet],
  selector: 'adm-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {}
