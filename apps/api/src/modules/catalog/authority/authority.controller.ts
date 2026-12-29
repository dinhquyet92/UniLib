import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../../auth/public.js';
import { Authorities, AUTHORITY_KINDS, type AuthorityKind } from './authority.service.js';
import { AuthorityMerges } from './merge.service.js';

type Raw = Record<string, unknown>;

/** Tên chuẩn của tác giả, đơn vị, đề mục. Biên mục viên xem và nối; gộp, hoàn tác, xoá chỉ người quản lý tên kiểm soát. */
@Controller('v1/authority')
@Access({ roles: ['cataloger', 'authority_manager'] })
export class AuthorityController {
  constructor(
    @Inject(Authorities) private readonly authorities: Authorities,
    @Inject(AuthorityMerges) private readonly merges: AuthorityMerges,
  ) {}

  @Get()
  list(@Query() raw: Raw) {
    return this.authorities.list({ kind: raw.kind === undefined || raw.kind === '' ? null : kindOf(raw.kind), q: textOf(raw.q), page: pageOf(raw.page) });
  }

  /** ?kind=person,organization&q=… Gợi ý khi đang gõ, tối đa 10. */
  @Get('search')
  search(@Query() raw: Raw) {
    const kinds = raw.kind === undefined || raw.kind === '' ? AUTHORITY_KINDS : String(raw.kind).split(',').map(kindOf);
    return this.authorities.search(kinds, textOf(raw.q));
  }

  @Get('duplicates')
  @Access({ roles: ['authority_manager'] })
  duplicates(@Query('kind') kind: unknown) {
    return this.authorities.duplicates(kindOf(kind));
  }

  @Post('merge/preview')
  @HttpCode(200)
  @Access({ roles: ['authority_manager'] })
  preview(@Body() body: Raw | undefined) {
    return this.merges.preview(body ?? {});
  }

  @Post('merge')
  @Access({ roles: ['authority_manager'] })
  merge(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.merges.apply(body ?? {}, user);
  }

  @Get('merges')
  @Access({ roles: ['authority_manager'] })
  recentMerges(@Query('page') page: unknown) {
    return this.merges.list(pageOf(page));
  }

  @Post('merges/:id/undo')
  @HttpCode(200)
  @Access({ roles: ['authority_manager'] })
  undo(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.merges.undo(id, user);
  }

  @Post()
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.authorities.create(body ?? {}, user);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.authorities.get(id);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.authorities.update(id, body ?? {}, user);
  }

  @Delete(':id')
  @Access({ roles: ['authority_manager'] })
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.authorities.remove(id, user);
  }

  @Get(':id/history')
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.authorities.history(id);
  }

  @Get(':id/records')
  records(@Param('id', ParseUUIDPipe) id: string, @Query('page') page: unknown) {
    return this.authorities.records(id, pageOf(page));
  }

  @Post(':id/refs')
  @HttpCode(200)
  link(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.authorities.link(id, body ?? {}, user);
  }

  @Delete(':id/refs/:to')
  unlink(@Param('id', ParseUUIDPipe) id: string, @Param('to', ParseUUIDPipe) to: string, @CurrentUser() user: Principal) {
    return this.authorities.unlink(id, to, user);
  }
}

function kindOf(value: unknown): AuthorityKind {
  if (!AUTHORITY_KINDS.includes(value as AuthorityKind)) throw new BadRequestException('"kind" không hợp lệ');
  return value as AuthorityKind;
}

function textOf(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 200 || value.includes('\u0000')) throw new BadRequestException('"q" không hợp lệ');
  return value.trim();
}

function pageOf(value: unknown): number {
  const page = Number(value || 1);
  if (!Number.isInteger(page) || page < 1 || page > 1_000) throw new BadRequestException('"page" không hợp lệ');
  return page;
}
