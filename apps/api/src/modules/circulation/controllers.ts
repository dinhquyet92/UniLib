import { BadRequestException, Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf } from '../catalog/public.js';
import { Desk, deskAt, refuse, staff, uuid } from './desk.js';

type Raw = Record<string, unknown>;

/** `requestKey` trong thân yêu cầu: khoá idempotency do máy khách tạo, để gửi lại an toàn khi mạng chập chờn. */
function keyOf(body: Raw | undefined): string | undefined {
  const key = body?.requestKey;
  if (key === undefined || typeof key === 'string') return key;
  throw new BadRequestException({ code: 'invalid', message: '"requestKey" phải là chuỗi' });
}

function barcodeOf(value: unknown): string {
  const code = typeof value === 'string' ? value.trim() : '';
  if (!/^[^\s\p{C}]{1,64}$/u.test(code)) throw new BadRequestException({ code: 'invalid', message: 'Mã vạch không hợp lệ' });
  return code;
}

/** Quầy mượn trả (docs/14-muon-tra.md, mục 14.5). Phạm vi cơ sở xét trong Desk. */
@Controller('v1/circulation')
@Access({ roles: ['circulation_desk', 'circulation_manager'] })
export class DeskController {
  constructor(@Inject(Desk) private readonly desk: Desk) {}

  @Get('libraries')
  libraries(@CurrentUser() user: Principal) {
    return this.desk.libraries(user);
  }

  @Get('patrons')
  patrons(@Query('q') q: unknown) {
    if (q !== undefined && (typeof q !== 'string' || q.length > 200)) throw new BadRequestException('"q" không hợp lệ');
    return this.desk.findPatrons((q as string | undefined) ?? '');
  }

  @Get('patrons/:id')
  patron(@Param('id', ParseUUIDPipe) id: string) {
    return this.desk.patron(id);
  }

  @Get('patrons/:id/clearance')
  clearance(@Param('id', ParseUUIDPipe) id: string) {
    return this.desk.clearance(id);
  }

  @Post('patrons/:id/payments')
  pay(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.pay(id, body ?? {}, user);
  }

  @Post('patrons/:id/card-block/release')
  releaseCard(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.releaseCard(id, body?.reason, user);
  }

  @Post('patrons/:id/waivers')
  waive(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.waive(id, body ?? {}, user);
  }

  @Post('checkouts')
  checkout(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.checkout(uuid(body?.personId, 'personId'), barcodeOf(body?.barcode), { kind: 'staff', user }, keyOf(body));
  }

  @Post('checkouts/quick')
  quick(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.quickCheckout(body ?? {}, user);
  }

  @Post('checkins')
  @HttpCode(200)
  checkin(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.checkin(barcodeOf(body?.barcode), { kind: 'staff', user }, keyOf(body));
  }

  @Post('loans/:id/renew')
  @HttpCode(200)
  renew(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.renew(id, staff(user), null, keyOf(body));
  }

  @Post('loans/:id/lost')
  @HttpCode(200)
  lost(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.lost(id, body ?? {}, user);
  }

  @Get('holds')
  holds(@Query('libraryId') libraryId: unknown, @CurrentUser() user: Principal) {
    const id = uuid(libraryId, 'libraryId');
    if (!deskAt(user, id)) throw refuse('wrong_library', 403);
    return this.desk.readyHolds(id);
  }

  @Get('instances')
  instances(@Query('q') q: unknown) {
    if (q !== undefined && (typeof q !== 'string' || q.length > 200)) throw new BadRequestException('"q" không hợp lệ');
    return this.desk.findInstances((q as string | undefined) ?? '');
  }

  @Post('holds')
  placeHold(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    const libraryId = uuid(body?.libraryId, 'libraryId');
    if (!deskAt(user, libraryId)) throw refuse('wrong_library', 403);
    return this.desk.placeHold(uuid(body?.personId, 'personId'), uuid(body?.instanceId, 'instanceId'), libraryId, actorOf(user), false);
  }

  @Post('holds/:id/cancel')
  @HttpCode(200)
  cancelHold(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.desk.cancelHold(id, actorOf(user), null, user);
  }

  @Get('rules')
  rules() {
    return this.desk.listRules();
  }

  @Put('rules')
  replaceRules(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.desk.replaceRules(body ?? {}, user);
  }

  @Get('rules/try')
  tryRule(@Query() raw: Raw, @CurrentUser() user: Principal) {
    return this.desk.tryCheckout(uuid(raw.personId, 'personId'), barcodeOf(raw.barcode), { kind: 'staff', user });
  }
}

/** Bạn đọc tự xem và tự làm. Chỉ chạm tới lượt mượn, đặt trước của chính mình. */
@Controller('v1/me')
@Access('member')
export class MyCirculationController {
  constructor(@Inject(Desk) private readonly desk: Desk) {}

  @Get('circulation')
  mine(@CurrentUser() user: Principal) {
    return this.desk.mine(actorOf(user));
  }

  @Post('loans/:id/renew')
  @HttpCode(200)
  renew(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.desk.renew(id, null, actorOf(user));
  }

  @Post('circulation/history')
  @HttpCode(200)
  keepHistory(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    if (typeof body?.keep !== 'boolean') throw new BadRequestException({ code: 'invalid', message: '"keep" phải là true hoặc false' });
    return this.desk.setKeepHistory(actorOf(user), body.keep);
  }

  @Post('holds')
  placeHold(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    const me = actorOf(user);
    return this.desk.placeHold(me, uuid(body?.instanceId, 'instanceId'), uuid(body?.libraryId, 'libraryId'), me, true);
  }

  @Post('holds/:id/cancel')
  @HttpCode(200)
  cancelHold(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    const me = actorOf(user);
    return this.desk.cancelHold(id, me, me, null);
  }
}

/** Trang tài liệu hỏi có đặt trước được không và ở cơ sở nào. Không có thông tin người mượn. */
@Controller('v1/instances')
export class HoldOptionsController {
  constructor(
    @Inject(Desk) private readonly desk: Desk,
    @Inject(Database) private readonly db: Database,
  ) {}

  @Get(':id/hold-options')
  @Access('public')
  async options(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.transaction(async (tx) => {
      const [found] = await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${id} AND visibility = 'public'`);
      if (!found) throw new NotFoundException();
      const libraries = await this.desk.holdOptions(id);
      return libraries.map(({ id: libraryId, name, copies, available, transfer }) =>
        ({ id: libraryId, name, copies, available, canHold: available === 0, ...(transfer && { transfer }) }));
    });
  }
}
