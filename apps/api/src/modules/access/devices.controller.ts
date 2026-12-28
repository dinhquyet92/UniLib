import {
  BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { ReaderDevices } from './devices.js';

const person = (user: Principal): string => {
  if (!user.person) throw new BadRequestException();
  return user.person.id;
};
/** Đường dẫn bạn đọc đã ký: không gồm chuỗi truy vấn. */
const pathOf = (request: FastifyRequest) => new URL(request.url, 'http://x').pathname;

/** Sổ thiết bị đọc offline của chính bạn đọc (docs/dac-ta/doc-offline.md, mục 6). */
@Controller('v1/devices')
@Access('member')
export class DevicesController {
  constructor(@Inject(ReaderDevices) private readonly devices: ReaderDevices) {}

  @Get()
  list(@CurrentUser() user: Principal) {
    return this.devices.list(person(user));
  }

  @Post()
  @HttpCode(200)
  register(@Body() body: { name?: unknown; publicKey?: unknown } | undefined, @CurrentUser() user: Principal) {
    return this.devices.register(person(user), body?.name, body?.publicKey);
  }

  @Get('requests/:id')
  request(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.devices.requestStatus(person(user), id);
  }

  @Post('requests/:id/approve')
  @HttpCode(200)
  approve(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: { code?: unknown } | undefined, @CurrentUser() user: Principal,
    @Headers('x-device-proof') proof: string | undefined, @Req() request: FastifyRequest,
  ) {
    return this.devices.approve(person(user), proof, pathOf(request), id, body?.code);
  }

  @Post('reset')
  @HttpCode(200)
  reset(@Body() body: { name?: unknown; publicKey?: unknown } | undefined, @CurrentUser() user: Principal) {
    return this.devices.requestReset(person(user), body?.name, body?.publicKey);
  }

  @Post('reset/cancel')
  @HttpCode(200)
  cancelReset(
    @Body() body: { requestId?: unknown } | undefined, @CurrentUser() user: Principal,
    @Headers('x-device-proof') proof: string | undefined, @Req() request: FastifyRequest,
  ) {
    return this.devices.cancelReset(person(user), proof, pathOf(request), body?.requestId);
  }

  @Post(':id/make-primary')
  @HttpCode(200)
  makePrimary(
    @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal,
    @Headers('x-device-proof') proof: string | undefined, @Req() request: FastifyRequest,
  ) {
    return this.devices.makePrimary(person(user), proof, pathOf(request), id);
  }

  @Delete(':id')
  remove(
    @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal,
    @Headers('x-device-proof') proof: string | undefined, @Req() request: FastifyRequest,
  ) {
    return this.devices.remove(person(user), proof, pathOf(request), id);
  }
}

/** Thủ thư xác minh người rồi đặt lại thiết bị ngay, khi bạn đọc mất máy chính (không chờ 24 giờ). */
@Controller('v1/admin/readers')
@Access({ roles: ['circulation_desk', 'circulation_manager'] })
export class ReaderDevicesAdminController {
  constructor(@Inject(ReaderDevices) private readonly devices: ReaderDevices) {}

  @Post(':person/devices/reset')
  @HttpCode(200)
  reset(@Param('person', ParseUUIDPipe) personId: string, @CurrentUser() user: Principal) {
    return this.devices.librarianReset(user.person?.id ?? user.sub, personId);
  }
}
