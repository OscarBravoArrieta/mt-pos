import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

/** Shell raíz de app-public. Las pantallas llegan como rutas desde libs/. */
@Component({
  imports: [RouterOutlet],
  selector: 'pub-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {}
