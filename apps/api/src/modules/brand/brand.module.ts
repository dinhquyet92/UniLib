import { Controller, Get, Header, Inject, Module, NotFoundException, Param, ParseUUIDPipe, StreamableFile } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';

@Controller('v1/brand')
class BrandController {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** Nhận diện đang dùng của trường. Công khai: trang chủ cần trước khi đăng nhập. */
  @Get()
  @Access('public')
  async published() {
    const [brand] = await this.db.transaction((tx) =>
      tx.query(sql`
        SELECT version, school_name AS "schoolName", library_name AS "libraryName",
               primary_color AS "primaryColor", accent_color AS "accentColor",
               heading_font AS "headingFont", corner, contact, logo_key AS logo, favicon_key AS favicon, hero_key AS hero
          FROM platform.brand WHERE status = 'published'`),
    );
    if (!brand) throw new NotFoundException();
    return brand;
  }

  /** Chỉ ảnh mà bản đang dùng trỏ tới. Mã đổi khi đổi ảnh nên trình duyệt giữ lâu được. */
  @Get('images/:id')
  @Access('public')
  @Header('cache-control', 'public, max-age=31536000, immutable')
  @Header('x-content-type-options', 'nosniff')
  async image(@Param('id', ParseUUIDPipe) id: string) {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ image: Buffer; mediaType: string }>(sql`
        SELECT i.image, i.media_type AS "mediaType" FROM platform.brand_image i
          JOIN platform.brand b ON b.tenant_id = i.tenant_id AND i.id::text IN (b.logo_key, b.favicon_key, b.hero_key)
         WHERE i.id = ${id} AND i.state = 'done' AND b.status = 'published'`),
    );
    if (!row) throw new NotFoundException();
    return new StreamableFile(row.image, { type: row.mediaType });
  }
}

@Module({ controllers: [BrandController] })
export class BrandModule {}
