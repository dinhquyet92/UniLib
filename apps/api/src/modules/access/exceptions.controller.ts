import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { invalid } from '../catalog/public/input.js';
import { Exceptions, OFFICER, type Tab, TABS } from './exceptions.js';

type Raw = Record<string, unknown>;

/** Căn cứ ngoại lệ bản quyền, trong ứng dụng quản trị. Mỗi lần ghi trả về lại danh sách. */
@Controller('v1/access/exceptions')
@Access({ roles: [OFFICER, 'repository_manager', 'cataloger'] })
export class ExceptionsController {
  constructor(@Inject(Exceptions) private readonly exceptions: Exceptions) {}

  @Get()
  list(@Query('tab') tab: string | undefined, @CurrentUser() user: Principal) {
    const wanted = (tab ?? 'pending') as Tab;
    if (!TABS.includes(wanted)) throw invalid({ tab: 'Mục không đúng' });
    return this.exceptions.list(wanted, user);
  }

  @Get('records/:id')
  documents(@Param('id', ParseUUIDPipe) id: string) {
    return this.exceptions.documents(id);
  }

  @Post('new')
  @HttpCode(200)
  propose(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.exceptions.propose(body ?? {}, user);
  }

  @Put('kinds/:kind')
  @Access({ roles: [OFFICER] })
  setKind(@Param('kind') kind: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.exceptions.setKind(kind, body ?? {}, user);
  }

  @Post(':id/decision')
  @HttpCode(200)
  @Access({ roles: [OFFICER] })
  decide(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.exceptions.decide(id, body ?? {}, user);
  }

  @Post(':id/revoke')
  @HttpCode(200)
  @Access({ roles: [OFFICER] })
  revoke(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.exceptions.revoke(id, body ?? {}, user);
  }
}
