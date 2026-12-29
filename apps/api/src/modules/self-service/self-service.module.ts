import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { CurrentMachine, type Machine, MachineClients } from '../../auth/public/machine.js';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { actorOf } from '../catalog/public.js';
import { CirculationDeskModule, CirculationModule } from '../circulation/public.js';
import { declareFeature } from '../events/public/features.js';
import { Kiosk } from './kiosk.js';
import { Stations } from './stations.js';

type Raw = Record<string, unknown>;

/** API cho cầu nối SIP2 (docs/dac-ta/inventory.md, mục 2). Thông tin định danh đi trong thân, không nằm trên địa chỉ. */
@Controller('v1/self-service')
@Access({ machine: 'sip:session' })
class KioskController {
  constructor(@Inject(Kiosk) private readonly kiosk: Kiosk) {}

  @Get('session')
  @Header('cache-control', 'no-store')
  session(@CurrentMachine() machine: Machine) {
    return this.kiosk.session(machine);
  }

  @Post('patrons/lookup')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  patron(@Body() body: Raw | undefined, @CurrentMachine() machine: Machine) {
    return this.kiosk.patron(machine, body?.code);
  }

  @Post('items/lookup')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  item(@Body() body: Raw | undefined, @CurrentMachine() machine: Machine) {
    return this.kiosk.item(machine, body?.barcode);
  }

  @Post('checkout')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  checkout(@Body() body: Raw | undefined, @CurrentMachine() machine: Machine) {
    return this.kiosk.checkout(machine, body ?? {});
  }

  @Post('checkin')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  checkin(@Body() body: Raw | undefined, @CurrentMachine() machine: Machine) {
    return this.kiosk.checkin(machine, body ?? {});
  }

  @Post('patrons/block')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  block(@Body() body: Raw | undefined, @CurrentMachine() machine: Machine) {
    return this.kiosk.blockPatron(machine, body ?? {});
  }

  @Post('fees/paid')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  feePaid(@Body() body: Raw | undefined, @CurrentMachine() machine: Machine) {
    return this.kiosk.feePaid(machine, body ?? {});
  }

  @Post('renew')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  renew(@Body() body: Raw | undefined, @CurrentMachine() machine: Machine) {
    return this.kiosk.renew(machine, body ?? {});
  }
}

/** Khai trạm tự mượn. Trạm cho mượn được sách nên thuộc quyền quản lý mượn trả. */
@Controller('v1/self-service/stations')
@Access({ roles: ['circulation_manager'] })
class StationController {
  constructor(@Inject(Stations) private readonly stations: Stations) {}

  @Get()
  list() {
    return this.stations.list();
  }

  @Post()
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.stations.create(body ?? {}, actorOf(user));
  }

  @Put(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    await this.stations.update(id, body ?? {}, actorOf(user));
    return { id };
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    await this.stations.remove(id, actorOf(user));
    return { id };
  }
}

@Module({
  imports: [CirculationDeskModule, CirculationModule],
  controllers: [KioskController, StationController],
  providers: [
    Kiosk, Stations,
    { provide: MachineClients, inject: [Database], useFactory: (db: Database) => new MachineClients(db) },
    declareFeature('self_service', 'Tự phục vụ (SIP2)', 'Trạm tự mượn, tủ trả sách nối qua cầu nối SIP2 trong mạng của trường.'),
  ],
})
export class SelfServiceModule {}
