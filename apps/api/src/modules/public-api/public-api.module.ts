import { Module } from '@nestjs/common';
import { ApiClientsController } from './clients.controller.js';
import { PublicApiController } from './public-api.controller.js';

@Module({ controllers: [PublicApiController, ApiClientsController] })
export class PublicApiModule {}
