import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { Notes } from './notes.js';
import { engagementData } from './personal-data.js';
import { Shelves } from './shelves.js';

type Raw = Record<string, unknown>;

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

@Controller('v1/notes')
@Access('member')
class NoteController {
  constructor(@Inject(Notes) private readonly notes: Notes) {}

  @Get()
  list(@CurrentUser() { person }: Principal, @Query('objectId') objectId?: string) {
    return this.notes.list(person!.id, objectId);
  }

  @Post()
  create(@Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    return this.notes.create(person!.id, body ?? {});
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    return this.notes.update(person!.id, id, body ?? {});
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() { person }: Principal) {
    return this.notes.remove(person!.id, id);
  }
}

@Controller('v1/shelves')
@Access('member')
class ShelfController {
  constructor(@Inject(Shelves) private readonly shelves: Shelves) {}

  @Get()
  list(@CurrentUser() { person }: Principal) {
    return this.shelves.list(person!.id);
  }

  @Post()
  create(@Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    return this.shelves.create(person!.id, body?.name);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() { person }: Principal) {
    return this.shelves.remove(person!.id, id);
  }

  @Post(':id/items')
  @HttpCode(200)
  add(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() { person }: Principal) {
    return this.shelves.add(person!.id, id, body?.instanceId);
  }

  @Delete(':id/items/:instanceId')
  take(@Param('id', ParseUUIDPipe) id: string, @Param('instanceId', ParseUUIDPipe) instanceId: string, @CurrentUser() { person }: Principal) {
    return this.shelves.take(person!.id, id, instanceId);
  }
}

@Module({ controllers: [ReadingPositionController, NoteController, ShelfController], providers: [Notes, Shelves, engagementData] })
export class EngagementModule {}
