import { Body, Controller, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { declareFeature } from '../events/public/features.js';
import { Rooms } from './rooms.js';
import { spaceData } from './personal-data.js';

type Raw = Record<string, unknown>;
const MANAGER = { roles: ['space_manager'] } as const;

@Controller('v1/rooms')
class RoomController {
  constructor(@Inject(Rooms) private readonly rooms: Rooms) {}

  @Get()
  @Access('member')
  day(@Query('date') date: unknown) {
    return this.rooms.day(date);
  }

  @Get('mine')
  @Access('member')
  mine(@CurrentUser() user: Principal) {
    return this.rooms.mine(user.person!.id);
  }

  @Post(':id/bookings')
  @Access('member')
  book(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.rooms.book(user.person!.id, id, body ?? {});
  }

  @Post('bookings/:id/cancel')
  @HttpCode(200)
  @Access('member')
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.rooms.cancelOwn(user.person!.id, id);
  }

  @Get('manage')
  @Access(MANAGER)
  manage(@Query('date') date: unknown, @CurrentUser() user: Principal) {
    return this.rooms.manage(date, user);
  }

  @Post('manage')
  @Access(MANAGER)
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.rooms.save(null, body ?? {}, user);
  }

  @Put('manage/:id')
  @Access(MANAGER)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.rooms.save(id, body ?? {}, user);
  }

  @Post('manage/bookings/:id')
  @HttpCode(200)
  @Access(MANAGER)
  mark(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.rooms.mark(id, body?.state, user);
  }
}

/** Đặt phòng và chỗ ngồi (docs/dac-ta/phong-ghi-chu.md). */
@Module({
  controllers: [RoomController],
  providers: [Rooms, spaceData, declareFeature('rooms', 'Đặt phòng và chỗ ngồi', 'Bạn đọc đặt phòng học nhóm, chỗ ngồi ở cổng thư viện. Cần khai phòng trước.')],
})
export class SpaceModule {}
