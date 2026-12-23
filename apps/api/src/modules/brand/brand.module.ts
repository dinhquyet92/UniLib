import { Controller, Get, Inject, Module, NotFoundException } from '@nestjs/common';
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
               heading_font AS "headingFont", corner, contact
          FROM platform.brand WHERE status = 'published'`),
    );
    if (!brand) throw new NotFoundException();
    return brand;
  }
}

@Module({ controllers: [BrandController] })
export class BrandModule {}
