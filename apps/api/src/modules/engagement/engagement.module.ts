import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Module, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';

/** Trang đang đọc dở. RLS bảo đảm mỗi người chỉ thấy của mình. */
@Controller('v1/reading-positions')
class ReadingPositionController {
  constructor(@Inject(Database) private readonly db: Database) {}

  @Get(':objectId')
  @Access('member')
  async get(@Param('objectId', ParseUUIDPipe) objectId: string) {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ page: number }>(sql`SELECT page FROM engagement.reading_position WHERE digital_object_id = ${objectId}`),
    );
    return { page: row?.page ?? null };
  }

  @Post(':objectId')
  @HttpCode(200)
  @Access('member')
  async save(
    @Param('objectId', ParseUUIDPipe) objectId: string,
    @Body() body: { page?: unknown } | undefined,
    @CurrentUser() { person }: Principal,
  ) {
    const page = body?.page;
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 100_000) throw new BadRequestException();
    try {
      await this.db.transaction((tx) =>
        tx.query(sql`
          INSERT INTO engagement.reading_position (person_id, digital_object_id, page)
          VALUES (${person?.id}, ${objectId}, ${page})
          ON CONFLICT (tenant_id, person_id, digital_object_id) DO UPDATE SET page = EXCLUDED.page, updated_at = now()`),
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23503') throw new NotFoundException(); // không có tài liệu này
      throw error;
    }
    return { page };
  }
}

@Module({ controllers: [ReadingPositionController] })
export class EngagementModule {}
