import { Component } from '@angular/core';
import { IonApp } from '@ionic/angular/ion-app';
import { IonRouterOutlet } from '@ionic/angular/ion-router-outlet';
import { ThemeToggle } from '@mt-pos/shared-ui';

/** Shell raíz de app-movil (Ionic + Capacitor). */
@Component({
  imports: [IonApp, IonRouterOutlet, ThemeToggle],
  selector: 'mov-root',
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {}
