import { Controller, Get } from '@nestjs/common';
import { Public } from '@mt-pos/backend-tenancy';
import { AppService } from './app.service';

/** Saludo del backend: sirve de chequeo de vida, sin token. */
@Public()
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getData() {
    return this.appService.getData();
  }
}
