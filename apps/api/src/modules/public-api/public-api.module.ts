import { Module } from '@nestjs/common';
import { CirculationDeskModule } from '../circulation/public.js';
import { ApiClientsController } from './clients.controller.js';
import { PublicApiController } from './public-api.controller.js';

@Module({ imports: [CirculationDeskModule], controllers: [PublicApiController, ApiClientsController] })
export class PublicApiModule {}
