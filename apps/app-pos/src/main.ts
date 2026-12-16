import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { initPlatform } from './platform/platform-init';

// En Android deja el puente de sync en `window` antes de que Angular lo pida.
initPlatform();
bootstrapApplication(App, appConfig).catch((err) => console.error(err));
