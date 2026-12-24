import { Module } from '@nestjs/common';
import { DeskCatalogModule } from '../catalog/public.js';
import { DeskController, HoldOptionsController, MyCirculationController } from './controllers.js';
import { Desk } from './desk.js';

/** Quầy mượn trả, trang bạn đọc, việc nền của đặt trước (docs/14-muon-tra.md). */
@Module({
  imports: [DeskCatalogModule],
  controllers: [DeskController, MyCirculationController, HoldOptionsController],
  providers: [Desk],
  exports: [Desk],
})
export class CirculationDeskModule {}
